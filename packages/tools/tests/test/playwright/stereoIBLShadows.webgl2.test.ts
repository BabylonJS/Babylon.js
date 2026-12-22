import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// The IBL shadows rendering pipeline renders the shadows of each camera, and of each eye of a stereo or XR camera, in a texture covering
// the view of the camera. The eyes of an XR camera without multiview render side by side in the viewports of one framebuffer: the
// materials must sample the shadows of each eye relative to its viewport, as the eye does when it renders on its own into a target of its size.
test("samples the IBL shadows of each eye rendering side by side as each eye alone", async ({ page }) => {
    await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

    const result = await page.evaluate(async () => {
        const BABYLON = window.BABYLON;
        const eyeSize = 64;

        const offAxis = (left: number, right: number, bottom: number, top: number) => {
            const m = BABYLON.Matrix.PerspectiveFovLH(Math.PI / 2, 1, 0.1, 100).m;
            return BABYLON.Matrix.FromValues(
                2 / (right - left),
                0,
                0,
                0,
                0,
                2 / (top - bottom),
                0,
                0,
                -(right + left) / (right - left),
                -(top + bottom) / (top - bottom),
                m[10],
                m[11],
                0,
                0,
                m[14],
                0
            );
        };
        const eyes = [
            { position: new BABYLON.Vector3(-0.2, 0, -3), projection: offAxis(-1.1, 0.7, -0.8, 0.6) },
            { position: new BABYLON.Vector3(0.2, 0, -3), projection: offAxis(-0.7, 1.1, -0.8, 0.6) },
        ];

        const createEngine = (width: number, height: number) => {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            return new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
        };

        // a shadows texture standing for the shadows of the view of the eye being rendered (a pattern over the whole texture)
        const createShadows = (scene: any) => {
            const size = 32;
            const data = new Uint8Array(size * size * 4);
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    const value = ((x >> 2) + (y >> 2)) % 2 ? 255 : 40 + x * 6;
                    data.set([value, value, 0, 255], (y * size + x) * 4);
                }
            }
            return new BABYLON.RawTexture(data, size, size, BABYLON.Constants.TEXTUREFORMAT_RGBA, scene, false, false, BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE);
        };

        // the plugin the IBL shadows rendering pipeline adds to its receivers (not exported by the bundle)
        const IBLShadowsPluginMaterial = (() => {
            const engine = createEngine(4, 4);
            try {
                const scene = new BABYLON.Scene(engine);
                const camera = new BABYLON.FreeCamera("probe", BABYLON.Vector3.Zero(), scene);
                const material = new BABYLON.StandardMaterial("probe", scene);
                const pipeline = new BABYLON.IblShadowsRenderPipeline("probe", scene, {}, [camera]);
                pipeline.addShadowReceivingMaterial(material);
                const pluginClass = material.pluginManager!.getPlugin("IBLShadowsPluginMaterial")!.constructor as any;
                pipeline.dispose();
                return pluginClass;
            } finally {
                engine.dispose();
            }
        })();

        const createScene = (engine: any) => {
            const scene = new BABYLON.Scene(engine);
            scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
            const material = new BABYLON.StandardMaterial("receiver", scene);
            material.disableLighting = true;
            material.emissiveColor = BABYLON.Color3.White();
            const plugin = new IBLShadowsPluginMaterial(material);
            plugin.iblShadowsTexture = createShadows(scene).getInternalTexture();
            plugin.shadowOpacity = 1;
            plugin.isEnabled = true;
            // as the IBL shadows rendering pipeline sets its receivers up
            plugin._shadowsFillTexture = true;
            const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 20 }, scene);
            plane.material = material;
            return scene;
        };

        const createEye = (scene: any, name: string, eye: (typeof eyes)[number]) => {
            const camera = new BABYLON.FreeCamera(name, eye.position.clone(), scene);
            camera.setTarget(eye.position.add(new BABYLON.Vector3(0, 0, 1)));
            camera.freezeProjectionMatrix(eye.projection.clone());
            return camera;
        };

        const render = async (engine: any, scene: any, width: number) => {
            await scene.whenReadyAsync();
            scene.render();
            scene.render();
            const gl = engine._gl as WebGL2RenderingContext;
            const pixels = new Uint8Array(width * eyeSize * 4);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
            gl.readPixels(0, 0, width, eyeSize, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            return pixels;
        };

        const alone: Uint8Array[] = [];
        for (const [index, eye] of eyes.entries()) {
            const engine = createEngine(eyeSize, eyeSize);
            try {
                const scene = createScene(engine);
                scene.activeCamera = createEye(scene, `eye${index}`, eye);
                alone.push(await render(engine, scene, eyeSize));
            } finally {
                engine.dispose();
            }
        }

        const engine = createEngine(eyeSize * 2, eyeSize);
        let pixels: Uint8Array;
        try {
            const scene = createScene(engine);
            const head = new BABYLON.FreeCamera("head", new BABYLON.Vector3(0, 0, -3), scene);
            head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
            eyes.forEach((eye, index) => {
                const rigCamera = createEye(scene, `eye${index}`, eye);
                rigCamera.isRigCamera = true;
                rigCamera.rigParent = head;
                rigCamera.viewport = new BABYLON.Viewport(index * 0.5, 0, 0.5, 1);
                head._rigCameras.push(rigCamera);
            });
            scene.activeCamera = head;
            pixels = await render(engine, scene, eyeSize * 2);
        } finally {
            engine.dispose();
        }
        const together = [0, 1].map((index) => {
            const out = new Uint8Array(eyeSize * eyeSize * 4);
            for (let y = 0; y < eyeSize; y++) {
                out.set(pixels.subarray((y * eyeSize * 2 + index * eyeSize) * 4, (y * eyeSize * 2 + index * eyeSize + eyeSize) * 4), y * eyeSize * 4);
            }
            return out;
        });

        const compare = (a: Uint8Array, b: Uint8Array) => {
            let count = 0;
            for (let i = 0; i < a.length; i += 4) {
                if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 3) {
                    count++;
                }
            }
            return count / (a.length / 4);
        };
        const brightness = (p: Uint8Array) => p.reduce((s, v, i) => (i % 4 === 3 ? s : s + v), 0) / (p.length / 4);
        return { brightness: alone.map(brightness), togetherVsAlone: [compare(together[0], alone[0]), compare(together[1], alone[1])] };
    });

    if (process.env.STEREO_EVIDENCE_DIR) {
        // eslint-disable-next-line no-console
        console.log(JSON.stringify({ iblShadows: result }));
    }
    // the shadows are sampled (the pattern shows)
    expect(Math.min(...result.brightness)).toBeGreaterThan(20);
    // each eye samples the shadows as the eye alone
    expect(result.togetherVsAlone[0]).toBeLessThan(0.002);
    expect(result.togetherVsAlone[1]).toBeLessThan(0.002);
});
