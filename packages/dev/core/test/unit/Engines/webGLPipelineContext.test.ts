import { RegisterEngineUniformBuffer } from "core/Engines/Extensions/engine.uniformBuffer.pure";
import { ThinEngine } from "core/Engines/thinEngine.pure";
import { WebGLPipelineContext } from "core/Engines/WebGL/webGLPipelineContext";
import { type Effect } from "core/Materials/effect";
import { describe, expect, it, vi } from "vitest";

describe("WebGLPipelineContext", () => {
    it.each([
        [false, ["unused", "codes", "colour"], { unused: 0, codes: 1, colour: 2 }],
        [true, ["codes", "colour"], { codes: 0, colour: 1 }],
    ])("preserves samplers compiled during context loss (restored: %s)", (restoreContext, expectedList, expectedSamplers) => {
        const pipelineContext = new WebGLPipelineContext();
        const names = ["unused", "codes", "colour"];
        const samplerList = [...names];
        const uniforms: Record<string, WebGLUniformLocation | null> = {};
        const isContextLost = vi.fn(() => true);
        const getUniforms = vi.fn<() => (WebGLUniformLocation | null)[]>(() => [null, null, null]);
        pipelineContext.engine = {
            supportsUniformBuffers: false,
            getUniforms,
            getAttributes: vi.fn(() => []),
            _gl: { isContextLost },
        } as unknown as WebGLPipelineContext["engine"];
        const effect = {
            getUniform: vi.fn((name: string) => uniforms[name]),
            bindUniformBlock: vi.fn(),
        } as unknown as Effect;
        const samplers: Record<string, number> = {};

        pipelineContext._fillEffectInformation(effect, {}, [...names], uniforms, samplerList, samplers, [], []);

        if (restoreContext) {
            isContextLost.mockReturnValue(false);
            getUniforms.mockReturnValue([null, {} as WebGLUniformLocation, {} as WebGLUniformLocation]);
            // The same sampler dictionary is reused on restoration, as in the production path.
            pipelineContext._fillEffectInformation(effect, {}, [...names], uniforms, samplerList, samplers, [], []);
        }

        expect(samplerList).toEqual(expectedList);
        expect(samplers).toEqual(expectedSamplers);
    });

    it.each([
        ["a live WebGL context", { isContextLost: () => false }],
        ["no WebGL context", undefined],
    ])("prunes unused samplers and renumbers the remaining samplers with %s", (_name, gl) => {
        const pipelineContext = new WebGLPipelineContext();
        const samplerList = ["unused", "codes", "unusedMiddle", "colour"];
        const uniforms: Record<string, WebGLUniformLocation | null> = {};
        pipelineContext.engine = {
            supportsUniformBuffers: false,
            getUniforms: vi.fn(() => [null, {} as WebGLUniformLocation, null, {} as WebGLUniformLocation]),
            getAttributes: vi.fn(() => []),
            _gl: gl,
        } as unknown as WebGLPipelineContext["engine"];
        const effect = {
            getUniform: vi.fn((name: string) => uniforms[name]),
            bindUniformBlock: vi.fn(),
        } as unknown as Effect;
        const samplers: Record<string, number> = {};

        pipelineContext._fillEffectInformation(effect, {}, [...samplerList], uniforms, samplerList, samplers, [], []);

        expect(samplerList).toEqual(["codes", "colour"]);
        expect(samplers).toEqual({ codes: 0, colour: 1 });
    });
});

// the two implementations of the engine binding: the one of ThinEngine, and the one installed by the uniform buffer extension
const baseBindUniformBlock = ThinEngine.prototype.bindUniformBlock;
RegisterEngineUniformBuffer();
const extensionBindUniformBlock = ThinEngine.prototype.bindUniformBlock;

describe("WebGLPipelineContext uniform blocks", () => {
    const inactiveBlocks = new Set(["Scene", "Absent"]);
    const createLinkedContext = (bindUniformBlock: ThinEngine["bindUniformBlock"]) => {
        const pipelineContext = new WebGLPipelineContext();
        const gl = {
            isContextLost: vi.fn(() => false),
            getUniformBlockIndex: vi.fn((_program: WebGLProgram, name: string) => (inactiveBlocks.has(name) ? 0xffffffff : 1)),
            uniformBlockBinding: vi.fn(),
        };
        const engine = {
            supportsUniformBuffers: true,
            getUniforms: vi.fn(() => []),
            getAttributes: vi.fn(() => []),
            _gl: gl,
            _isRenderingStateCompiled: vi.fn(() => true),
            bindUniformBlock,
        };
        pipelineContext.engine = engine as unknown as WebGLPipelineContext["engine"];
        pipelineContext.program = {} as WebGLProgram;
        // a parallel-compiled program: isReady would poll the compilation and finalize the program again
        pipelineContext.isParallelCompiled = true;
        const effect = {
            getUniform: vi.fn(),
            bindUniformBlock: vi.fn((name: string, index: number) => pipelineContext.engine.bindUniformBlock(pipelineContext, name, index)),
        } as unknown as Effect;
        const fill = () => pipelineContext._fillEffectInformation(effect, { Material: 0, Scene: 1 }, [], {}, [], {}, [], []);
        return { pipelineContext, gl, engine, fill };
    };

    it.each([
        ["ThinEngine", baseBindUniformBlock],
        ["the uniform buffer extension", extensionBindUniformBlock],
    ])("reuses the block index of the binding set up by %s and looks up an unlisted block once, without polling the compilation", (_name, bindUniformBlock) => {
        const { pipelineContext, gl, engine, fill } = createLinkedContext(bindUniformBlock);

        // nothing can be told before the bindings are set up
        expect(pipelineContext._isUniformBlockActive("Material")).toBe(true);
        expect(gl.getUniformBlockIndex).not.toHaveBeenCalled();

        fill();
        const bindingQueries = gl.getUniformBlockIndex.mock.calls.length;
        expect(bindingQueries).toBe(2);
        // only the INVALID_INDEX of the inactive block needs the context to be checked: a valid index proves the block is active
        expect(gl.isContextLost).toHaveBeenCalledTimes(1);
        expect(pipelineContext._isUniformBlockActive("Material")).toBe(true);
        expect(pipelineContext._isUniformBlockActive("Scene")).toBe(false);
        expect(gl.getUniformBlockIndex).toHaveBeenCalledTimes(bindingQueries);

        // a block the effect does not list is looked up on its first query only
        expect(pipelineContext._isUniformBlockActive("Displacement")).toBe(true);
        expect(pipelineContext._isUniformBlockActive("Absent")).toBe(false);
        expect(pipelineContext._isUniformBlockActive("Displacement")).toBe(true);
        expect(pipelineContext._isUniformBlockActive("Absent")).toBe(false);
        expect(gl.getUniformBlockIndex).toHaveBeenCalledTimes(bindingQueries + 2);
        expect(engine._isRenderingStateCompiled).not.toHaveBeenCalled();
    });

    it("does not keep the answers of a lost context", () => {
        const { pipelineContext, gl, fill } = createLinkedContext(extensionBindUniformBlock);
        gl.isContextLost.mockReturnValue(true);
        gl.getUniformBlockIndex.mockReturnValue(0xffffffff);

        fill();
        expect(pipelineContext._isUniformBlockActive("Material")).toBe(true);
        expect(pipelineContext._isUniformBlockActive("Scene")).toBe(true);
        expect(pipelineContext._isUniformBlockActive("Displacement")).toBe(true);

        // the bindings are set up again on restoration
        gl.isContextLost.mockReturnValue(false);
        gl.getUniformBlockIndex.mockImplementation((_program: WebGLProgram, name: string) => (inactiveBlocks.has(name) ? 0xffffffff : 1));
        fill();
        expect(pipelineContext._isUniformBlockActive("Material")).toBe(true);
        expect(pipelineContext._isUniformBlockActive("Scene")).toBe(false);
        expect(pipelineContext._isUniformBlockActive("Displacement")).toBe(true);
    });
});
