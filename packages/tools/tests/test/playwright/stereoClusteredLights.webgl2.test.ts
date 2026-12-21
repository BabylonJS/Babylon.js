import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// Clustered lights seen by a stereo rig: a wall lit by many small point lights, whose circles of light straddle the tiles the lights are
// clustered into. The eyes are far apart, turned outwards and have asymmetric frustums, so that they see the lights in different tiles and
// at different depths. Each eye must be lit as it is when it renders on its own: with both eyes in one draw (multiview), each eye has its
// own tile mask and depth slices; with the eyes rendered one after the other side by side in the canvas, the tiles of each eye cover its
// viewport. The controls show the scene is sensitive to a wrong clustering: clustering an eye with the other eye's view, or indexing the
// tiles of the right eye from the corner of the canvas.
const Cases = [
    ["multiview", "PBRMaterial"],
    ["multiview", "StandardMaterial"],
    ["side by side", "PBRMaterial"],
    ["side by side", "StandardMaterial"],
] as const;

for (const [mode, materialName] of Cases) {
    test(`lights each eye as it is lit alone: ${mode}, ${materialName}`, async ({ page }) => {
        await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
        await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

        const result = await page.evaluate(
            async ({ multiview, materialName }) => {
                const BABYLON = window.BABYLON;
                const size = 64;
                const canvas = document.createElement("canvas");
                // side by side: both eyes in one canvas
                canvas.width = multiview ? size : size * 2;
                canvas.height = size;
                const engine = new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
                try {
                    if (multiview && !engine.getCaps().multiview) {
                        return { skipped: "Requires WebGL2 with OVR_multiview2 and uniform buffers." };
                    }
                    const scene = new BABYLON.Scene(engine);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                    scene.ambientColor = BABYLON.Color3.Black();
                    scene.imageProcessingConfiguration.toneMappingEnabled = false;
                    scene.imageProcessingConfiguration.exposure = 1;

                    const container = new BABYLON.ClusteredLightContainer("cluster", [], scene);
                    if (!container.isSupported) {
                        return { skipped: "Clustered lights are not supported." };
                    }
                    // an odd number of tiles: the tiles of an eye side by side do not fall on whole texels of a mask shared by the eyes
                    container.horizontalTiles = 63;
                    container.verticalTiles = 61;

                    // a wall 4 m away lit by small lights 30 cm in front of it
                    let material: any;
                    if (materialName === "PBRMaterial") {
                        material = new BABYLON.PBRMaterial("wall", scene);
                        material.albedoColor = BABYLON.Color3.White();
                        material.metallic = 0;
                        material.roughness = 1;
                        material.environmentBRDFTexture = null;
                    } else {
                        material = new BABYLON.StandardMaterial("wall", scene);
                        material.diffuseColor = BABYLON.Color3.White();
                        material.specularColor = BABYLON.Color3.Black();
                    }
                    const wall = BABYLON.MeshBuilder.CreatePlane("wall", { size: 20 }, scene);
                    wall.position.z = 4;
                    wall.material = material;

                    let seed = 7;
                    const random = () => {
                        seed = (seed * 16807) % 2147483647;
                        return seed / 2147483647;
                    };
                    for (let index = 0; index < 48; index++) {
                        const light = new BABYLON.PointLight(`light${index}`, new BABYLON.Vector3(random() * 8 - 4, random() * 6 - 3, 3.7), scene);
                        light.range = 0.35 + random() * 0.3;
                        light.intensity = materialName === "PBRMaterial" ? 0.2 : 1;
                        light.diffuse = new BABYLON.Color3(0.3 + random() * 0.7, 0.3 + random() * 0.7, 0.3 + random() * 0.7);
                        light.specular = BABYLON.Color3.Black();
                        container.addLight(light);
                    }

                    // eyes 60 cm apart, turned outwards, with asymmetric frustums (wider on the outer side), the head between them
                    const tan = (degrees: number) => Math.tan((degrees * Math.PI) / 180);
                    const offCenter = (tanLeft: number, tanRight: number, tanUp: number, tanDown: number) => {
                        const near = 0.1;
                        const far = 100;
                        const m = new Float32Array(16);
                        m[0] = 2 / (tanLeft + tanRight);
                        m[8] = (tanLeft - tanRight) / (tanLeft + tanRight);
                        m[5] = 2 / (tanUp + tanDown);
                        m[9] = (tanDown - tanUp) / (tanUp + tanDown);
                        m[10] = (far + near) / (far - near);
                        m[11] = 1;
                        m[14] = (-2 * far * near) / (far - near);
                        return BABYLON.Matrix.FromArray(m);
                    };
                    const projections = [offCenter(tan(45), tan(35), tan(40), tan(42)), offCenter(tan(35), tan(45), tan(40), tan(42))];
                    const eyePositions = [new BABYLON.Vector3(-0.3, 0, 0), new BABYLON.Vector3(0.3, 0, 0)];
                    const eyeYaws = [-0.12, 0.12];
                    const head = new BABYLON.FreeCamera("head", BABYLON.Vector3.Zero(), scene);
                    head.freezeProjectionMatrix(projections[0].clone());
                    head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
                    const eyes = eyePositions.map((position, index) => {
                        const eye = new BABYLON.TargetCamera(`eye${index}`, position.clone(), scene);
                        eye.rotation.y = eyeYaws[index];
                        eye.isRigCamera = true;
                        eye.rigParent = head;
                        eye.freezeProjectionMatrix(projections[index].clone());
                        if (!multiview) {
                            eye.viewport = new BABYLON.Viewport(index * 0.5, 0, 0.5, 1);
                        }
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
                    const readCanvas = (x: number, width: number) => {
                        const pixels = new Uint8Array(width * size * 4);
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                        gl.readPixels(x, 0, width, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                        return pixels;
                    };

                    // each eye on its own, in a canvas the size of its view
                    engine.setSize(size, size);
                    const single = new BABYLON.TargetCamera("single", BABYLON.Vector3.Zero(), scene);
                    scene.activeCamera = single;
                    const renderAlone = async (eye: number, clusteredFrom: any = null) => {
                        single.position.copyFrom(eyePositions[eye]);
                        single.rotation.y = eyeYaws[eye];
                        single.freezeProjectionMatrix(projections[eye].clone());
                        single.getViewMatrix(true);
                        const updateBatches = container._updateBatches;
                        if (clusteredFrom) {
                            // the control: the lights clustered with the view of another camera
                            container._updateBatches = (camera: any) => updateBatches.call(container, camera ?? clusteredFrom);
                        }
                        await render();
                        container._updateBatches = updateBatches;
                        return readCanvas(0, size);
                    };
                    const alone = [await renderAlone(0), await renderAlone(1)];
                    const clusteredFromOtherEye = [await renderAlone(0, eyes[1]), await renderAlone(1, eyes[0])];
                    engine.setSize(multiview ? size : size * 2, size);

                    let together: Uint8Array[];
                    let control: Uint8Array | null = null;
                    scene.activeCamera = head;
                    if (multiview) {
                        // both eyes at once, as WebXR sets it up: the output of the head is a 2-layer multiview target
                        const multiviewHead = head as any;
                        multiviewHead._resizeOrCreateMultiviewTexture(size, size);
                        const output = multiviewHead._multiviewTexture;
                        multiviewHead._multiviewTexture = null;
                        head.outputRenderTarget = output;
                        head._renderingMultiview = true;
                        await render();
                        const readLayer = (layer: number) => {
                            const pixels = new Uint8Array(size * size * 4);
                            const framebuffer = gl.createFramebuffer();
                            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
                            gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, output.renderTarget._colorTextureArray, 0, layer);
                            gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                            gl.deleteFramebuffer(framebuffer);
                            return pixels;
                        };
                        together = [readLayer(0), readLayer(1)];
                    } else {
                        // the eyes one after the other, side by side in the canvas
                        await render();
                        together = [readCanvas(0, size), readCanvas(size, size)];
                        // the control: the tiles of the right eye indexed from the corner of the canvas
                        const getViewport = engine._getViewportInFragmentCoordinates;
                        engine._getViewportInFragmentCoordinates = function () {
                            const viewport = getViewport.call(engine);
                            return { x: 0, y: 0, width: viewport.width, height: viewport.height };
                        };
                        await render();
                        engine._getViewportInFragmentCoordinates = getViewport;
                        control = readCanvas(size, size);
                    }

                    // the share of pixels whose color differs by more than a quantization step
                    const differing = (a: Uint8Array, b: Uint8Array) => {
                        let count = 0;
                        for (let i = 0; i < a.length; i += 4) {
                            if (Math.abs(a[i] - b[i]) > 3 || Math.abs(a[i + 1] - b[i + 1]) > 3 || Math.abs(a[i + 2] - b[i + 2]) > 3) {
                                count++;
                            }
                        }
                        return count / (a.length / 4);
                    };
                    const lit = (a: Uint8Array) => {
                        let count = 0;
                        for (let i = 0; i < a.length; i += 4) {
                            if (a[i] + a[i + 1] + a[i + 2] > 30) {
                                count++;
                            }
                        }
                        return count / (a.length / 4);
                    };

                    return {
                        error: gl.getError(),
                        lit: [lit(alone[0]), lit(alone[1])],
                        clusteredFromOtherEyeVsAlone: [differing(clusteredFromOtherEye[0], alone[0]), differing(clusteredFromOtherEye[1], alone[1])],
                        controlVsAlone: control ? differing(control, alone[1]) : null,
                        togetherVsAlone: [differing(together[0], alone[0]), differing(together[1], alone[1])],
                    };
                } finally {
                    engine.dispose();
                }
            },
            { multiview: mode === "multiview", materialName }
        );

        test.skip("skipped" in result, "skipped" in result ? result.skipped : "");
        if ("skipped" in result) {
            return;
        }
        expect(result.error).toBe(0);
        // the lights light a good part of the view of each eye
        expect(Math.min(...result.lit)).toBeGreaterThan(0.2);
        // the scene tells the clustering of an eye from that of the other eye
        expect(Math.min(...result.clusteredFromOtherEyeVsAlone)).toBeGreaterThan(0.01);
        if (result.controlVsAlone !== null) {
            expect(result.controlVsAlone).toBeGreaterThan(0.01);
        }
        // and each eye is lit together as it is alone
        expect(result.togetherVsAlone[0]).toBeLessThan(0.002);
        expect(result.togetherVsAlone[1]).toBeLessThan(0.002);
    });
}
