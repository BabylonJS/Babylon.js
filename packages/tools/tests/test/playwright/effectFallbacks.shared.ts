import { expect, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** What an effect whose first variant does not compile did once its define fallback applied. */
export type EffectFallbackResult = {
    /** Whether the effect compiled; false once it reported its error with every fallback tried. */
    compiled: boolean;
    /** The defines the effect ended with. */
    defines: string;
    /** The error the effect reported, if it did not compile. */
    error: string;
    /** The red, green, blue and alpha bytes of a pixel the effect drew, or blue, green, red and alpha: WebGPU may read back BGRA. */
    pixel: number[];
    gpuErrors: string[];
    /** How many times each preparation hook ran, for the vertex and fragment shaders of every variant prepared. */
    hookCalls: { afterIncludes: number; finalCode: number };
};

/**
 * Create an effect from a small GLSL shader with three defines: GREEN colors its output green, BROKEN (defined with a value)
 * adds a statement that does not compile, and BROKEN_EXTRA, defined first, does nothing. A fallback removes BROKEN, so the
 * effect must compile on its second try with GREEN and BROKEN_EXTRA still set, and draw green.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @param glslES3 whether the shader is written in GLSL ES 3, whose conditionals WebGL leaves to the driver
 * @param brokenDefine the directive that defines BROKEN, which may carry comments
 * @param fixedAfter the last published release that the case fails on, whose builds and older ones skip it
 * @returns whether the effect compiled, its defines, and the color it drew
 */
export const renderEffectFallbackAsync = async (
    page: Page,
    engineName: "webgl2" | "webgpu",
    glslES3 = false,
    brokenDefine = "#define BROKEN 1",
    fixedAfter = "9.38.1"
): Promise<EffectFallbackResult> => {
    const baseUrl = getGlobalConfig().baseUrl;
    await page.goto(baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, fixedAfter);
    // Load the GLSL translators that WebGPU needs from the build under test.
    await page.evaluate(evaluateInitEngine, { engineName, baseUrl });

    const shaderOptions = { glslES3, brokenDefine };
    try {
        return await page.evaluate(async ({ glslES3, brokenDefine }) => {
            const B = window.BABYLON;
            const engine: InstanceType<typeof B.AbstractEngine> = window.engine!;
            const gpuErrors: string[] = [];
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

            const vertexSource = `${glslES3 ? "#version 300 es" : ""}
                precision highp float;
                ${glslES3 ? "in" : "attribute"} vec2 position;
                void main(void) {
                    gl_Position = vec4(position, 0.0, 1.0);
                }`;
            const color = glslES3 ? "fragColor" : "gl_FragColor";
            const fragmentSource = `${glslES3 ? "#version 300 es" : ""}
                precision highp float;
                ${glslES3 ? "out vec4 fragColor;" : ""}
                void main(void) {
                    ${color} = vec4(1.0, 0.0, 0.0, 1.0);
                #ifdef GREEN
                    ${color} = vec4(0.0, 1.0, 0.0, 1.0);
                #endif
                #ifdef BROKEN
                    ${color} = undeclaredColor;
                #endif
                }`;
            const fallbacks = new B.EffectFallbacks();
            fallbacks.addFallback(0, "BROKEN");
            const hookCalls = { afterIncludes: 0, finalCode: 0 };

            let error = "";
            const effect = await new Promise<InstanceType<typeof B.Effect>>((resolve) => {
                const created = engine.createEffect(
                    { vertexSource, fragmentSource },
                    {
                        attributes: ["position"],
                        uniformsNames: [],
                        samplers: [],
                        defines: `#define BROKEN_EXTRA\n#define GREEN\n${brokenDefine}\n`,
                        fallbacks,
                        processCodeAfterIncludes: (_shaderType, code) => {
                            hookCalls.afterIncludes++;
                            return code;
                        },
                        processFinalCode: (_shaderType, code) => {
                            hookCalls.finalCode++;
                            return code;
                        },
                        onCompiled: (compiled) => resolve(compiled),
                        // Only called once every fallback has been tried.
                        onError: (failed, errors) => {
                            error = errors;
                            resolve(failed);
                        },
                    },
                    engine
                );
                // A failure the effect does not report must not hang the test.
                setTimeout(() => resolve(created), 20000);
            });
            const compiled = effect.isReady();

            let pixel: number[] = [];
            if (compiled) {
                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(0, 0, 1, 1);
                new B.FreeCamera("camera", new B.Vector3(0, 0, -5), scene);
                const renderer = new B.EffectRenderer(engine);
                const wrapper = new B.EffectWrapper({ engine, name: "effectFallback", vertexShader: vertexSource, attributeNames: ["position"], blockCompilation: true });
                wrapper.effect = effect;
                scene.onAfterRenderObservable.add(() => renderer.render(wrapper));

                let framesLeft = 0;
                let rendered = () => {};
                engine.runRenderLoop(() => {
                    scene.render();
                    if (--framesLeft === 0) {
                        rendered();
                    }
                });
                await new Promise<void>((resolve) => {
                    framesLeft = 5;
                    rendered = resolve;
                });
                pixel = await new Promise<number[]>((resolve, reject) => {
                    scene.onAfterRenderObservable.addOnce(() => {
                        engine.readPixels(engine.getRenderWidth() >> 1, engine.getRenderHeight() >> 1, 1, 1).then((data) => resolve(Array.from(data as Uint8Array)), reject);
                    });
                });
                engine.stopRenderLoop();
                await device?.queue.onSubmittedWorkDone();
                renderer.dispose();
            }

            return { compiled, defines: effect.defines, error, pixel, gpuErrors, hookCalls };
        }, shaderOptions);
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * Check that the effect compiled without the define its fallback removed, kept its other define, and drew with it.
 * @param result what renderEffectFallbackAsync read back
 * @param defines the lines the defines should end with
 */
export const expectEffectFallback = (result: EffectFallbackResult, defines = ["#define BROKEN_EXTRA", "#define GREEN"]) => {
    expect(result.compiled, `the effect did not compile once its fallback applied: ${result.error}`).toBe(true);
    // The fallback removes the whole BROKEN directive, value included, and leaves BROKEN_EXTRA alone.
    expect(result.defines.split("\n").filter((line) => line !== "")).toEqual(defines);
    const [first, green, third, alpha] = result.pixel;
    expect(first, "red or blue").toBeLessThanOrEqual(2);
    expect(green, "green").toBeGreaterThanOrEqual(253);
    expect(third, "blue or red").toBeLessThanOrEqual(2);
    expect(alpha, "alpha").toBeGreaterThanOrEqual(253);
    expect(result.gpuErrors).toEqual([]);
};
