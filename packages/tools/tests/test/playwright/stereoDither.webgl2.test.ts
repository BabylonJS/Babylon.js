import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// Noise indexed by the position of a fragment on the screen (the blue noise of OpenPBR, the dithering and the vignette of the image
// processing done by the materials) seen by a stereo rig whose eyes render one after the other side by side in the canvas. Both eyes see
// the same view here, so each half of the canvas must be what an eye renders alone, in a canvas the size of its view: the same noise at
// the same place in each eye (no binocular shimmer). The control shows the noise is visible: indexed from the corner of the canvas, the
// right eye gets another noise.
const Cases = ["OpenPBRMaterial", "PBRMaterial", "StandardMaterial"] as const;

for (const materialName of Cases) {
    test(`gives both eyes side by side the same screen-space noise: ${materialName}`, async ({ page }) => {
        await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
        await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

        const result = await page.evaluate(
            async ({ materialName }) => {
                const BABYLON = window.BABYLON;
                const size = 64;
                const canvas = document.createElement("canvas");
                canvas.width = size * 2;
                canvas.height = size;
                const engine = new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
                try {
                    const scene = new BABYLON.Scene(engine);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                    scene.imageProcessingConfiguration.toneMappingEnabled = false;
                    scene.imageProcessingConfiguration.exposure = 1;

                    let seed = 11;
                    const random = () => {
                        seed = (seed * 16807) % 2147483647;
                        return seed / 2147483647;
                    };

                    let material: any;
                    if (materialName === "OpenPBRMaterial") {
                        // a blue noise of our own (the default one is downloaded)
                        const noiseSize = 256;
                        const noise = new Uint8Array(noiseSize * noiseSize * 4);
                        for (let i = 0; i < noise.length; i++) {
                            noise[i] = Math.floor(random() * 256);
                        }
                        const noiseTexture = new BABYLON.RawTexture(
                            noise,
                            noiseSize,
                            noiseSize,
                            BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            scene,
                            false,
                            false,
                            BABYLON.Texture.NEAREST_SAMPLINGMODE
                        );
                        noiseTexture.wrapU = BABYLON.Texture.WRAP_ADDRESSMODE;
                        noiseTexture.wrapV = BABYLON.Texture.WRAP_ADDRESSMODE;
                        (BABYLON.OpenPBRMaterial as any)._noiseTextures[scene.uniqueId] = noiseTexture;

                        // a cube map with a different color on each face, reflected by a rough anisotropic metal: its samples are jittered by the noise
                        const faceColors = [
                            [255, 0, 0],
                            [0, 255, 0],
                            [0, 0, 255],
                            [255, 255, 0],
                            [0, 255, 255],
                            [255, 0, 255],
                        ];
                        const faceSize = 16;
                        const faces = faceColors.map((color) => {
                            const data = new Uint8Array(faceSize * faceSize * 4);
                            for (let i = 0; i < faceSize * faceSize; i++) {
                                data.set([color[0], color[1], color[2], 255], i * 4);
                            }
                            return data;
                        });
                        scene.environmentTexture = new BABYLON.RawCubeTexture(scene, faces, faceSize);
                        material = new BABYLON.OpenPBRMaterial("material", scene);
                        material.baseColor = BABYLON.Color3.White();
                        material.baseMetalness = 1;
                        material.specularRoughness = 0.6;
                        material.specularRoughnessAnisotropy = 1;
                    } else {
                        // the image processing of the material: dithering and vignette
                        material = materialName === "PBRMaterial" ? new BABYLON.PBRMaterial("material", scene) : new BABYLON.StandardMaterial("material", scene);
                        if (materialName === "PBRMaterial") {
                            material.albedoColor = new BABYLON.Color3(0.5, 0.5, 0.5);
                            material.unlit = true;
                        } else {
                            material.disableLighting = true;
                            material.emissiveColor = new BABYLON.Color3(0.5, 0.5, 0.5);
                        }
                        const imageProcessing = new BABYLON.ImageProcessingConfiguration();
                        imageProcessing.ditheringEnabled = true;
                        imageProcessing.ditheringIntensity = 0.25;
                        imageProcessing.vignetteEnabled = true;
                        imageProcessing.vignetteWeight = 4;
                        imageProcessing.applyByPostProcess = false;
                        material.imageProcessingConfiguration = imageProcessing;
                    }
                    const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 3, segments: 32 }, scene);
                    sphere.position.z = 3;
                    sphere.material = material;
                    const wall = BABYLON.MeshBuilder.CreatePlane("wall", { size: 20 }, scene);
                    wall.position.z = 6;
                    wall.material = material;

                    // both eyes see the same view, side by side in the canvas
                    const projection = BABYLON.Matrix.PerspectiveFovLH(Math.PI / 2, 1, 0.1, 100);
                    const head = new BABYLON.FreeCamera("head", BABYLON.Vector3.Zero(), scene);
                    head.freezeProjectionMatrix(projection.clone());
                    head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
                    const eyes = [0, 1].map((index) => {
                        const eye = new BABYLON.TargetCamera(`eye${index}`, BABYLON.Vector3.Zero(), scene);
                        eye.isRigCamera = true;
                        eye.rigParent = head;
                        eye.freezeProjectionMatrix(projection.clone());
                        eye.viewport = new BABYLON.Viewport(index * 0.5, 0, 0.5, 1);
                        return eye;
                    });
                    head._rigCameras.push(...eyes);

                    const gl = (engine as any)._gl as WebGL2RenderingContext;
                    const render = async () => {
                        await scene.whenReadyAsync();
                        for (let frame = 0; frame < 3; frame++) {
                            scene.render();
                        }
                    };
                    const readCanvas = (x: number) => {
                        const pixels = new Uint8Array(size * size * 4);
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                        gl.readPixels(x, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                        return pixels;
                    };

                    // an eye alone, in a canvas the size of its view
                    engine.setSize(size, size);
                    const single = new BABYLON.FreeCamera("single", BABYLON.Vector3.Zero(), scene);
                    single.freezeProjectionMatrix(projection.clone());
                    scene.activeCamera = single;
                    await render();
                    const alone = readCanvas(0);

                    engine.setSize(size * 2, size);
                    scene.activeCamera = head;
                    await render();
                    const together = [readCanvas(0), readCanvas(size)];

                    // the control: screen-space noise indexed from the corner of the canvas
                    const getViewport = engine._getViewportInFragmentCoordinates;
                    let control: Uint8Array | null = null;
                    if (getViewport) {
                        engine._getViewportInFragmentCoordinates = function () {
                            const viewport = getViewport.call(engine);
                            return { x: 0, y: 0, width: viewport.width, height: viewport.height };
                        };
                        await render();
                        engine._getViewportInFragmentCoordinates = getViewport;
                        control = readCanvas(size);
                    }

                    // the share of pixels whose color differs
                    const differing = (a: Uint8Array, b: Uint8Array) => {
                        let count = 0;
                        for (let i = 0; i < a.length; i += 4) {
                            if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
                                count++;
                            }
                        }
                        return count / (a.length / 4);
                    };
                    // the noise: the share of pixels whose color differs from their neighbor on the right
                    let noisy = 0;
                    for (let i = 0; i < alone.length - 4; i += 4) {
                        if (alone[i] !== alone[i + 4] || alone[i + 1] !== alone[i + 5] || alone[i + 2] !== alone[i + 6]) {
                            noisy++;
                        }
                    }

                    return {
                        error: gl.getError(),
                        noisy: noisy / (alone.length / 4),
                        controlVsAlone: control ? differing(control, alone) : null,
                        togetherVsAlone: [differing(together[0], alone), differing(together[1], alone)],
                    };
                } finally {
                    engine.dispose();
                }
            },
            { materialName }
        );

        expect(result.error).toBe(0);
        // the noise is visible
        expect(result.noisy).toBeGreaterThan(0.2);
        expect(result.controlVsAlone).toBeGreaterThan(0.1);
        // and each eye gets the noise it gets alone, at the same place
        expect(result.togetherVsAlone[0]).toBe(0);
        expect(result.togetherVsAlone[1]).toBe(0);
    });
}
