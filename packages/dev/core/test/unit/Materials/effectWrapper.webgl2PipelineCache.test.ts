import { Engine } from "core/Engines/engine";
import { type WebGLPipelineContext } from "core/Engines/WebGL/webGLPipelineContext";
import { Effect } from "core/Materials/effect";
import { EffectRenderer, EffectWrapper } from "core/Materials/effectRenderer";
import { generatePipelineContext } from "core/Materials/effect.webgl.functions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateMockWebGL2Canvas } from "../Engines/mockWebGL2Canvas";

// The WebGL2 pipeline cache must not give two effects with different keys the same program: when the wrapper releases the effect
// it replaced, the program the new effect draws with must stay alive.
describe("EffectWrapper.updateEffect with the WebGL2 pipeline cache", () => {
    const shaderName = "effectWrapperPipelineCacheTest";
    let engine: Engine;
    let deletedPrograms: Set<unknown>;
    let usedPrograms: unknown[];
    let drawnPrograms: unknown[];

    beforeEach(() => {
        vi.stubGlobal("WebGL2RenderingContext", { SRGB: 0x8c40, SRGB8: 0x8c41, SRGB8_ALPHA8: 0x8c43 });
        Effect.ShadersStore[shaderName + "VertexShader"] = "attribute vec2 position; void main() { gl_Position = vec4(position, 0., 1.); }";
        Effect.ShadersStore[shaderName + "PixelShader"] = "void main() { gl_FragColor = vec4(1.); }";

        const { canvas, context } = CreateMockWebGL2Canvas();
        // Shaders compile and programs link
        let nextId = 0;
        deletedPrograms = new Set();
        usedPrograms = [];
        drawnPrograms = [];
        Object.assign(context, {
            createShader: () => ({ shader: nextId++ }),
            createProgram: () => ({ program: nextId++ }),
            getShaderParameter: () => true,
            getProgramParameter: () => true,
            getUniformLocation: () => ({}),
            getAttribLocation: () => 0,
            deleteProgram: (program: unknown) => deletedPrograms.add(program),
            useProgram: (program: unknown) => usedPrograms.push(program),
            createVertexArray: () => ({ vertexArray: nextId++ }),
            // The program a draw call uses is the last one bound
            drawElements: () => drawnPrograms.push(usedPrograms[usedPrograms.length - 1]),
        });
        engine = new Engine(canvas, false);
    });

    afterEach(() => {
        engine.dispose();
        delete Effect.ShadersStore[shaderName + "VertexShader"];
        delete Effect.ShadersStore[shaderName + "PixelShader"];
        vi.unstubAllGlobals();
    });

    it("keeps the program of the new effect when the defines only differ by their line endings", async () => {
        expect(engine.shaderPlatformName).toBe("WEBGL2");
        const wrapper = new EffectWrapper({
            engine,
            name: shaderName,
            vertexShader: shaderName,
            fragmentShader: shaderName,
            attributeNames: ["position"],
            uniformNames: [],
            samplerNames: [],
            defines: "#define VARIANT_A\r\n#define VARIANT_B",
            useShaderStore: true,
        });
        const first = wrapper.effect;
        await first.whenCompiledAsync();
        expect(first.isReady()).toBe(true);

        wrapper.updateEffect("#define VARIANT_A\n#define VARIANT_B");
        const effect = wrapper.effect;
        await effect.whenCompiledAsync();

        expect(effect).not.toBe(first);
        expect(first.isDisposed).toBe(true);
        const program = (effect.getPipelineContext() as WebGLPipelineContext).program;
        expect(program).toBeTruthy();
        expect(deletedPrograms.has(program)).toBe(false);
        expect(effect.isReady()).toBe(true);

        // Drawing with the wrapper uses the live program
        engine.enableEffect(wrapper.drawWrapper);
        expect(usedPrograms[usedPrograms.length - 1]).toBe(program);
        const renderer = new EffectRenderer(engine);
        renderer.render(wrapper);
        expect(drawnPrograms).toEqual([program]);
        expect(deletedPrograms.has(program)).toBe(false);

        renderer.dispose();
        wrapper.dispose(true);
        expect(deletedPrograms.has(program)).toBe(true);
    });
    it("keeps the program shared by a same-key effect created from the after-compilation observer", async () => {
        const options = {
            engine,
            name: shaderName,
            vertexShader: shaderName,
            fragmentShader: shaderName,
            attributeNames: ["position"],
            uniformNames: [],
            samplerNames: [],
            useShaderStore: true,
        };
        const wrapper = new EffectWrapper({ ...options, defines: "#define FIRST" });
        await wrapper.effect.whenCompiledAsync();
        const first = wrapper.effect;

        // While the effect for SECOND compiles, an observer asks the wrapper for the same, still uncached, key
        let reentered = false;
        const observer = engine.onAfterShaderCompilationObservable.add(() => {
            if (!reentered) {
                reentered = true;
                wrapper.updateEffect("#define SECOND");
            }
        });
        wrapper.updateEffect("#define SECOND");
        engine.onAfterShaderCompilationObservable.remove(observer);
        expect(reentered).toBe(true);
        expect(first.isDisposed).toBe(true);

        const effect = wrapper.effect;
        await effect.whenCompiledAsync();
        expect(effect.isDisposed).toBe(false);
        expect(effect.isReady()).toBe(true);
        const program = (effect.getPipelineContext() as WebGLPipelineContext).program;
        expect(program).toBeTruthy();
        expect(deletedPrograms.has(program)).toBe(false);

        // A later request for the key gets the surviving effect, with a live program
        const other = new EffectWrapper({ ...options, defines: "#define SECOND" });
        expect(other.effect).toBe(effect);
        await other.effect.whenCompiledAsync();

        const renderer = new EffectRenderer(engine);
        renderer.render(wrapper);
        renderer.render(other);
        expect(drawnPrograms).toEqual([program, program]);
        expect(deletedPrograms.has(program)).toBe(false);

        // The program is deleted once, when the last user releases it
        wrapper.dispose(true);
        expect(deletedPrograms.has(program)).toBe(false);
        renderer.render(other);
        expect(drawnPrograms).toEqual([program, program, program]);
        other.dispose(true);
        expect(deletedPrograms.has(program)).toBe(true);
        expect((engine as any)._compiledEffects[effect._key]).toBeUndefined();
        renderer.dispose();
    });
    it("finds a pipeline precompiled with the same key when the key has carriage returns", async () => {
        const key = "precompiled\r\n#define VARIANT_A\r\n#define VARIANT_B";
        const gl = (engine as any)._gl;
        const pipeline = await generatePipelineContext({ shaderNameOrContent: shaderName, key }, gl);

        const effect = new Effect(shaderName, ["position"], [], [], engine, "#define VARIANT_A\r\n#define VARIANT_B", null, null, null, undefined, key);
        await effect.whenCompiledAsync();

        expect(effect.getPipelineContext()).toBe(pipeline);
        effect.dispose();
    });
});
