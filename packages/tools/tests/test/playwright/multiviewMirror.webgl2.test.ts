import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// A rig rendered with multiview (OVR_multiview2) the way WebXR renders it: the parent camera, at the head, renders both eyes at once into
// the two layers of its output. A mirror on the floor reflects colored boxes. Each eye must see the reflection as it does when it renders on
// its own (the mirror rendered from that eye), not the reflection seen by the left eye.
const Materials = ["StandardMaterial", "PBRMaterial", "BackgroundMaterial"] as const;

for (const materialName of Materials) {
    test(`reflects each eye's view of a mirror with multiview: ${materialName}`, async ({ page }) => {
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
            async ({ materialName }) => {
                const BABYLON = window.BABYLON;
                const size = 128;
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

                    // boxes of different colors floating above the floor, close to the eyes
                    const boxes = [
                        [-0.3, BABYLON.Color3.Red()],
                        [0, BABYLON.Color3.Green()],
                        [0.3, BABYLON.Color3.Blue()],
                    ].map(([x, color]: any, index) => {
                        const box = BABYLON.MeshBuilder.CreateBox(`box${index}`, { size: 0.2 }, scene);
                        box.position.set(x, 0.3, 1.2 + index * 0.15);
                        const material = new BABYLON.StandardMaterial(`box${index}`, scene);
                        material.disableLighting = true;
                        material.emissiveColor = color;
                        box.material = material;
                        return box;
                    });

                    // the mirror: the floor, reflecting the boxes
                    const mirror = new BABYLON.MirrorTexture("mirror", size, scene);
                    mirror.mirrorPlane = new BABYLON.Plane(0, -1, 0, 0);
                    mirror.renderList = boxes;
                    let material: any;
                    if (materialName === "PBRMaterial") {
                        material = new BABYLON.PBRMaterial("floor", scene);
                        material.albedoColor = BABYLON.Color3.Black();
                        material.metallic = 1;
                        material.roughness = 0;
                        material.environmentBRDFTexture = null;
                    } else if (materialName === "BackgroundMaterial") {
                        material = new BABYLON.BackgroundMaterial("floor", scene);
                        material.diffuseTexture = null;
                        material.reflectionFresnel = false;
                    } else {
                        material = new BABYLON.StandardMaterial("floor", scene);
                        material.disableLighting = true;
                        material.diffuseColor = BABYLON.Color3.Black();
                    }
                    material.reflectionTexture = mirror;
                    const floor = BABYLON.MeshBuilder.CreateGround("floor", { width: 4, height: 4 }, scene);
                    floor.material = material;

                    // eyes 0.5 m apart (each eye's reflection differs clearly from the other's), 0.5 m above the floor, looking down at the boxes
                    const projection = BABYLON.Matrix.PerspectiveFovLH(Math.PI / 2, 1, 0.05, 100);
                    const eyePositions = [new BABYLON.Vector3(-0.25, 0.5, 0), new BABYLON.Vector3(0.25, 0.5, 0)];
                    const target = (position: any) => new BABYLON.Vector3(position.x, 0, 1.3);
                    const head = new BABYLON.FreeCamera("head", new BABYLON.Vector3(0, 0.5, 0), scene);
                    head.setTarget(new BABYLON.Vector3(0, 0, 1.3));
                    head.freezeProjectionMatrix(projection.clone());
                    head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
                    const eyes = eyePositions.map((position, index) => {
                        const eye = new BABYLON.TargetCamera(`eye${index}`, position.clone(), scene);
                        eye.setTarget(target(position));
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
                    const readCanvas = () => {
                        const pixels = new Uint8Array(size * size * 4);
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                        return pixels;
                    };

                    // each eye on its own (the mirror rendered from that eye)
                    const single = new BABYLON.FreeCamera("single", BABYLON.Vector3.Zero(), scene);
                    single.freezeProjectionMatrix(projection.clone());
                    scene.activeCamera = single;
                    const renderFrom = async (position: any) => {
                        single.position.copyFrom(position);
                        single.setTarget(target(position));
                        await render();
                        return readCanvas();
                    };
                    const alone = [await renderFrom(eyePositions[0]), await renderFrom(eyePositions[1])];
                    // the control: the right eye with the mirror rendered from the left eye
                    await renderFrom(eyePositions[0]);
                    (mirror as any).render = () => {};
                    single.position.copyFrom(eyePositions[1]);
                    single.setTarget(target(eyePositions[1]));
                    scene.render();
                    const rightWithLeftReflection = readCanvas();
                    delete (mirror as any).render;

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
                        eyeLayers: !!mirror._eyeLayersTexture,
                        controlVsAlone: differing(rightWithLeftReflection, alone[1]),
                        multiviewVsAlone: [differing(together[0], alone[0]), differing(together[1], alone[1])],
                    };
                } finally {
                    engine.dispose();
                }
            },
            { materialName }
        );

        test.skip("skipped" in result, "skipped" in result ? result.skipped : "");
        if ("skipped" in result) {
            return;
        }
        expect(errors).toEqual([]);
        expect(result.error).toBe(0);
        expect(result.eyeLayers).toBe(true);
        // the scene tells the right eye's reflection from the left eye's
        expect(result.controlVsAlone).toBeGreaterThan(0.01);
        // and each eye renders both eyes at once as it renders alone
        expect(result.multiviewVsAlone[0]).toBeLessThan(0.002);
        expect(result.multiviewVsAlone[1]).toBeLessThan(0.002);
    });
}
