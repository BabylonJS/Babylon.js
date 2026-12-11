import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// A rig rendered with multiview (OVR_multiview2) the way WebXR renders it: the parent camera, at the head, renders both eyes at once into
// the two layers of its output. A mirror reflects a cube map whose faces have different colors, so what it reflects depends on where the
// eye is. Each eye must shade as it does when it renders on its own: from its own position, not from the head's.
const Cases = [
    ["PBRMaterial", "cube"],
    ["PBRMaterial", "box-projected cube"],
    ["OpenPBRMaterial", "cube"],
    ["OpenPBRMaterial", "box-projected cube"],
    ["StandardMaterial", "cube"],
    ["StandardMaterial", "box-projected cube"],
] as const;

for (const [materialName, reflection] of Cases) {
    test(`shades each eye from its own position with multiview: ${materialName}, ${reflection}`, async ({ page }) => {
        // a shader that fails to compile falls back to a variant without multiview: no error may be logged
        const errors: string[] = [];
        page.on("console", (message) => {
            if (message.type() === "error") {
                errors.push(message.text());
            }
        });
        await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
        await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

        const result = await page.evaluate(
            async ({ materialName, boxProjected }) => {
                const BABYLON = window.BABYLON;
                const size = 64;
                const canvas = document.createElement("canvas");
                canvas.width = size;
                canvas.height = size;
                const engine = new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
                try {
                    if (!engine.getCaps().multiview) {
                        return { skipped: "Requires WebGL2 with OVR_multiview2 and uniform buffers." };
                    }
                    const scene = new BABYLON.Scene(engine);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                    scene.imageProcessingConfiguration.toneMappingEnabled = false;
                    scene.imageProcessingConfiguration.exposure = 1;

                    // a cube map with a different color on each face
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
                    const cube = new BABYLON.RawCubeTexture(scene, faces, faceSize);
                    if (boxProjected) {
                        // a local cube map (a room 6 m wide around the mirror), whose reflection depends on the position of the eye
                        cube.boundingBoxSize = new BABYLON.Vector3(6, 6, 6);
                        cube.boundingBoxPosition = new BABYLON.Vector3(0, 0, 1);
                    }

                    // a mirror facing the eyes, 1.5 m away
                    let material: any;
                    if (materialName === "PBRMaterial") {
                        material = new BABYLON.PBRMaterial("mirror", scene);
                        material.albedoColor = BABYLON.Color3.White();
                        material.metallic = 1;
                        material.roughness = 0;
                        material.reflectionTexture = cube;
                        material.environmentBRDFTexture = null;
                    } else if (materialName === "OpenPBRMaterial") {
                        material = new BABYLON.OpenPBRMaterial("mirror", scene);
                        material.baseColor = BABYLON.Color3.White();
                        material.baseMetalness = 1;
                        material.specularRoughness = 0;
                        // the environment of the scene is what OpenPBR reflects
                        scene.environmentTexture = cube;
                    } else {
                        material = new BABYLON.StandardMaterial("mirror", scene);
                        material.disableLighting = true;
                        material.diffuseColor = BABYLON.Color3.Black();
                        material.specularColor = BABYLON.Color3.Black();
                        material.reflectionTexture = cube;
                    }
                    const mirror = BABYLON.MeshBuilder.CreatePlane("mirror", { size: 4 }, scene);
                    mirror.position.z = 1.5;
                    mirror.material = material;

                    // eyes 1 m apart looking along +z, the head between them: shading an eye's view from the head changes what the mirror reflects
                    const projection = BABYLON.Matrix.PerspectiveFovLH(Math.PI / 2, 1, 0.1, 100);
                    const head = new BABYLON.FreeCamera("head", BABYLON.Vector3.Zero(), scene);
                    head.freezeProjectionMatrix(projection.clone());
                    head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
                    const eyePositions = [new BABYLON.Vector3(-0.5, 0, 0), new BABYLON.Vector3(0.5, 0, 0)];
                    const eyes = eyePositions.map((position, index) => {
                        const eye = new BABYLON.TargetCamera(`eye${index}`, position.clone(), scene);
                        eye.isRigCamera = true;
                        eye.rigParent = head;
                        eye.freezeProjectionMatrix(projection.clone());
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

                    // each eye on its own into the canvas, shaded from its own position or (as a control) from the head's
                    const single = new BABYLON.FreeCamera("single", BABYLON.Vector3.Zero(), scene);
                    single.freezeProjectionMatrix(projection.clone());
                    scene.activeCamera = single;
                    const readCanvas = () => {
                        const pixels = new Uint8Array(size * size * 4);
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                        return pixels;
                    };
                    const renderFrom = async (position: any, shadedFrom: any = null) => {
                        single.position.copyFrom(position);
                        single.getViewMatrix(true);
                        (scene as any)._forcedViewPosition = shadedFrom;
                        await render();
                        (scene as any)._forcedViewPosition = null;
                        return readCanvas();
                    };
                    const alone = [await renderFrom(eyePositions[0]), await renderFrom(eyePositions[1])];
                    const shadedFromHead = [await renderFrom(eyePositions[0], BABYLON.Vector3.Zero()), await renderFrom(eyePositions[1], BABYLON.Vector3.Zero())];

                    // both eyes at once, as WebXR sets it up: the output of the head is a 2-layer multiview target
                    const multiviewHead = head as any;
                    multiviewHead._resizeOrCreateMultiviewTexture(size, size);
                    const output = multiviewHead._multiviewTexture;
                    multiviewHead._multiviewTexture = null;
                    head.outputRenderTarget = output;
                    head._renderingMultiview = true;
                    scene.activeCamera = head;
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
                    const together = [readLayer(0), readLayer(1)];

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

                    return {
                        error: gl.getError(),
                        // how much shading each eye's view from the head changes it: the reflection depends on the position of the eye
                        shadedFromHeadVsAlone: [differing(shadedFromHead[0], alone[0]), differing(shadedFromHead[1], alone[1])],
                        multiviewVsAlone: [differing(together[0], alone[0]), differing(together[1], alone[1])],
                    };
                } finally {
                    engine.dispose();
                }
            },
            { materialName, boxProjected: reflection === "box-projected cube" }
        );

        test.skip("skipped" in result, "skipped" in result ? result.skipped : "");
        if ("skipped" in result) {
            return;
        }
        expect(errors).toEqual([]);
        expect(result.error).toBe(0);
        // the scene tells the eyes apart from the head
        expect(Math.min(...result.shadedFromHeadVsAlone)).toBeGreaterThan(0.02);
        // and each eye renders both eyes at once as it renders alone
        expect(result.multiviewVsAlone[0]).toBeLessThan(0.002);
        expect(result.multiviewVsAlone[1]).toBeLessThan(0.002);
    });
}
