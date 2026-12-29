import { expect, test } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

test("a mesh with an external texture is not drawn while the video has no frame", async ({ page }) => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.ShaderMaterial);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName: "webgpu" });

    try {
        const { gpuErrors, ...colors } = await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = window.engine as InstanceType<typeof B.WebGPUEngine>;
            const gpuErrors: string[] = [];
            engine._device.addEventListener("uncapturederror", (event) => gpuErrors.push(event.error.message));

            // The video plays the stream of a white canvas, as it would play the stream of a camera
            const source = document.createElement("canvas");
            const context = source.getContext("2d")!;
            context.fillStyle = "white";
            const painting = setInterval(() => context.fillRect(0, 0, source.width, source.height), 16);
            const video = document.createElement("video");
            video.muted = true;
            const startAsync = async () => {
                const firstFrame = new Promise((resolve) => video.requestVideoFrameCallback(resolve));
                video.srcObject = source.captureStream();
                await video.play();
                await firstFrame;
            };

            const scene = new B.Scene(engine);
            scene.clearColor = new B.Color4(0, 1, 0, 1);
            new B.FreeCamera("camera", new B.Vector3(0, 0, -1), scene);
            const material = new B.ShaderMaterial(
                "video",
                scene,
                {
                    vertexSource: `
                        #include<sceneUboDeclaration>
                        #include<meshUboDeclaration>
                        attribute position : vec3f;
                        attribute uv : vec2f;
                        varying vUV : vec2f;
                        @vertex
                        fn main(input : VertexInputs) -> FragmentInputs {
                            vertexOutputs.position = scene.viewProjection * mesh.world * vec4f(vertexInputs.position, 1.0);
                            vertexOutputs.vUV = vertexInputs.uv;
                        }`,
                    fragmentSource: `
                        var videoSampler : sampler;
                        var videoTexture : texture_external;
                        varying vUV : vec2f;
                        @fragment
                        fn main(input : FragmentInputs) -> FragmentOutputs {
                            fragmentOutputs.color = textureSampleBaseClampToEdge(videoTexture, videoSampler, fragmentInputs.vUV);
                        }`,
                },
                { attributes: ["position", "uv"], uniformBuffers: ["Scene", "Mesh"], shaderLanguage: B.ShaderLanguage.WGSL }
            );
            material.setExternalTexture("videoTexture", engine.createExternalTexture(video));
            material.setTextureSampler("videoSampler", new B.TextureSampler().setParameters());
            B.MeshBuilder.CreatePlane("plane", { size: 4 }, scene).material = material;

            // Read the canvas during the frame: a WebGPU canvas texture cannot be read once the frame is presented.
            const renderAsync = async () => {
                let pixels: Promise<ArrayBufferView>;
                scene.onAfterRenderObservable.addOnce(() => {
                    pixels = engine.readPixels(0, 0, 1, 1);
                });
                engine.beginFrame();
                scene.render();
                engine.endFrame();
                // The first channel is the red or the blue one, depending on the format of the canvas
                const [redOrBlue, green] = (await pixels!) as Uint8Array;
                return green < 200 ? "nothing" : redOrBlue > 200 ? "video" : "background";
            };

            await startAsync();
            await scene.whenReadyAsync();
            const playing = await renderAsync();
            // From now on, the mesh is drawn without checking again that its material is ready
            scene.freezeActiveMeshes();
            video.srcObject = null;
            const withoutFrame = await renderAsync();
            await startAsync();
            const playingAgain = await renderAsync();

            clearInterval(painting);
            video.srcObject = null;
            scene.dispose();
            return { playing, withoutFrame, playingAgain, gpuErrors };
        });
        expect(gpuErrors).toEqual([]);
        expect(colors).toEqual({ playing: "video", withoutFrame: "background", playingAgain: "video" });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});
