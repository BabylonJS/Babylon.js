import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, getGlobalConfig } from "@tools/test-tools";
import { type WebGPUEngine } from "core/Engines/webgpuEngine";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

test("WebGPU vertex-forwarded vEyePosition compiles and renders distinct left and right eye values in multiview", async ({ page }) => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForFunction(() => !!window.BABYLON?.WebGPUEngine);
    await skipOnPublishedBuildsUpToAsync(page, "9.39.0");
    await page.evaluate(async () => {
        const canvas = document.getElementById("babylon-canvas") as HTMLCanvasElement;
        window.engine = await window.BABYLON.WebGPUEngine.CreateAsync(canvas, {
            antialias: false,
            useVertexEyePosition: true,
        });
    });
    try {
        const result = await page.evaluate(async () => {
            const BABYLON = window.BABYLON;
            const engine = window.engine as WebGPUEngine;
            const device = engine._device;

            const runEyeSelectionCase = async (includeRightEyeInVertex: boolean) => {
                const processor = engine._getShaderProcessor(BABYLON.ShaderLanguage.WGSL) as any;
                const context = engine._getShaderProcessingContext(BABYLON.ShaderLanguage.WGSL, true);
                const prevPureMode = processor.pureMode;
                let vertexCode: string;
                let fragmentCode: string;
                try {
                    processor.pureMode = true;
                    processor.initializeShaders(context);
                    processor.varyingProcessor("flat varying vEyeLayer : u32;", false, {}, undefined);

                    const vtxUbo = includeRightEyeInVertex
                        ? "struct Scene {\n  vEyePosition : vec4<f32>,\n  vEyePositionR : vec4<f32>,\n};\nvar<uniform> scene : Scene;\n"
                        : "struct Scene {\n  vEyePosition : vec4<f32>,\n};\nvar<uniform> scene : Scene;\n";
                    const fragUbo = "struct Scene {\n  vEyePosition : vec4<f32>,\n  vEyePositionR : vec4<f32>,\n};\nvar<uniform> scene : Scene;\n";

                    // Instance 0 draws the left half (x in [-1, 0]) with vEyeLayer = 0u;
                    // Instance 1 draws the right half (x in [0, 1]) with vEyeLayer = 1u.
                    const vertexSource =
                        vtxUbo +
                        "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                        "  var quad = array<vec2<f32>, 6>(\n" +
                        "    vec2<f32>(-1.0, -1.0), vec2<f32>(0.0, -1.0), vec2<f32>(-1.0, 1.0),\n" +
                        "    vec2<f32>(-1.0, 1.0), vec2<f32>(0.0, -1.0), vec2<f32>(0.0, 1.0)\n" +
                        "  );\n" +
                        "  var p = quad[vertexInputs.vertexIndex];\n" +
                        "  if (vertexInputs.instanceIndex != 0u) { p.x = p.x + 1.0; }\n" +
                        "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                        "  vertexOutputs.position = vec4<f32>(p, 0.0, 1.0);\n" +
                        "}\n";
                    const fragmentSource =
                        fragUbo +
                        "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                        "  let eye = select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u);\n" +
                        "  fragmentOutputs.color = vec4<f32>(eye.xyz, scene.vEyePosition.w);\n" +
                        "}\n";

                    ({ vertexCode, fragmentCode } = processor.finalizeShaders(vertexSource, fragmentSource));
                } finally {
                    processor.pureMode = prevPureMode;
                }

                const vsModule = device.createShaderModule({ code: vertexCode });
                const fsModule = device.createShaderModule({ code: fragmentCode });
                const [vsInfo, fsInfo] = await Promise.all([vsModule.getCompilationInfo(), fsModule.getCompilationInfo()]);
                const compileErrors = [...vsInfo.messages, ...fsInfo.messages].filter((m) => m.type === "error").map((m) => m.message);
                if (compileErrors.length > 0) {
                    throw new Error(`WGSL compilation failed: ${compileErrors.join("; ")}`);
                }

                const uniformBuffer = device.createBuffer({
                    size: 32,
                    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
                });
                // Left eye: red (1, 0, 0, 1), Right eye: green (0, 1, 0, 1).
                device.queue.writeBuffer(uniformBuffer, 0, new Float32Array([1, 0, 0, 1, 0, 1, 0, 1]));

                const target = device.createTexture({
                    size: [4, 2, 1],
                    format: "rgba8unorm",
                    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
                });
                const readback = device.createBuffer({
                    size: 256 * 2,
                    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
                });

                try {
                    device.pushErrorScope("validation");
                    const pipeline = device.createRenderPipeline({
                        layout: "auto",
                        vertex: { module: vsModule, entryPoint: "main" },
                        fragment: { module: fsModule, entryPoint: "main", targets: [{ format: "rgba8unorm" }] },
                        primitive: { topology: "triangle-list" },
                    });
                    const bindGroup = device.createBindGroup({
                        layout: pipeline.getBindGroupLayout(0),
                        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
                    });

                    const encoder = device.createCommandEncoder();
                    const pass = encoder.beginRenderPass({
                        colorAttachments: [
                            {
                                view: target.createView(),
                                loadOp: "clear",
                                storeOp: "store",
                                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                            },
                        ],
                    });
                    pass.setPipeline(pipeline);
                    pass.setBindGroup(0, bindGroup);
                    pass.draw(6, 2);
                    pass.end();
                    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: 256 }, [4, 2, 1]);
                    device.queue.submit([encoder.finish()]);

                    const validationError = await device.popErrorScope();
                    if (validationError) {
                        throw new Error(`WebGPU validation error: ${validationError.message}`);
                    }

                    await readback.mapAsync(GPUMapMode.READ);
                    const bytes = new Uint8Array(readback.getMappedRange());
                    const leftEyePixel = Array.from(bytes.slice(0, 4));
                    const rightEyePixel = Array.from(bytes.slice(12, 16));
                    return {
                        forwarded: vertexCode.includes("vEyePositionVertex_") && !/scene\.vEyePosition/.test(fragmentCode),
                        leftEyePixel,
                        rightEyePixel,
                    };
                } finally {
                    uniformBuffer.destroy();
                    target.destroy();
                    readback.destroy();
                }
            };

            const forwardedCase = await runEyeSelectionCase(true);
            const fallbackCase = await runEyeSelectionCase(false);
            return {
                useVertexEyePosition: engine.useVertexEyePosition,
                forwardedCase,
                fallbackCase,
            };
        });

        expect(result.useVertexEyePosition).toBe(true);
        // Matched multiview vertex + fragment: forwards via flat varying and preserves distinct left/right eye values.
        expect(result.forwardedCase.forwarded).toBe(true);
        expect(result.forwardedCase.leftEyePixel).toEqual([255, 0, 0, 255]);
        expect(result.forwardedCase.rightEyePixel).toEqual([0, 255, 0, 255]);
        // Mismatched vertex (missing vEyePositionR): leaves fragment select untouched and still preserves distinct left/right eyes.
        expect(result.fallbackCase.forwarded).toBe(false);
        expect(result.fallbackCase.leftEyePixel).toEqual([255, 0, 0, 255]);
        expect(result.fallbackCase.rightEyePixel).toEqual([0, 255, 0, 255]);
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});
