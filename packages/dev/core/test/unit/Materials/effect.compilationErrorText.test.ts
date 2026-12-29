import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComputeEffect, type IComputeEffectCreationOptions } from "core/Compute/computeEffect";
import { EngineFunctionContext } from "core/Engines/abstractEngine.functions";
import { NullEngine } from "core/Engines/nullEngine";
import { Effect, type IEffectCreationOptions, type IShaderPath } from "core/Materials/effect";
import { Logger } from "core/Misc/logger";

import "core/Engines/Extensions/engine.computeShader";

const Frames = "_finalizePipelineContext@babylon.js:1:1\n_prepareEffect@babylon.js:2:1";

// Safari and Firefox do not put the message in the stack
function CreateFramesOnlyError(message: string) {
    const error = new Error(message);
    error.stack = Frames;
    return error;
}

describe("Effect compilation error text", () => {
    let engine: NullEngine;
    let previousLoadFile: typeof EngineFunctionContext.loadFile;

    beforeEach(() => {
        engine = new NullEngine();
        previousLoadFile = EngineFunctionContext.loadFile;
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
    });

    afterEach(() => {
        EngineFunctionContext.loadFile = previousLoadFile;
        engine.dispose();
        vi.restoreAllMocks();
    });

    async function getErrorTextAsync(shader: IShaderPath, options: Partial<IEffectCreationOptions> = {}) {
        const onError = vi.fn();
        const onEffectError = vi.fn();
        engine.onEffectErrorObservable.addOnce(onEffectError);
        const effect = new Effect(shader, { attributes: [], uniformsNames: [], samplers: [], defines: "", onError, ...options } as unknown as IEffectCreationOptions, engine);
        await vi.waitFor(() => expect(onEffectError).toHaveBeenCalledOnce());

        const text = effect.getCompilationError();
        expect(onError).toHaveBeenCalledExactlyOnceWith(effect, text);
        expect(onEffectError.mock.calls[0][0]).toEqual({ effect, errors: text });
        return text;
    }

    it("has the message of a compile error once, whether the stack of the error contains it or not", async () => {
        const shader = { vertexSource: "void main() {}", fragmentSource: "void main() {}" };
        const message = "FRAGMENT SHADER ERROR: 0:2: 'missingValue' : undeclared identifier";
        const pipelineContext = engine.createPipelineContext(null);
        vi.spyOn(pipelineContext, "_getFragmentShaderCode").mockReturnValue("void main() {\n    gl_FragColor = missingValue;\n}");
        vi.spyOn(engine, "createPipelineContext").mockReturnValue(pipelineContext);
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync");

        prepare.mockRejectedValue(CreateFramesOnlyError(message));
        expect(await getErrorTextAsync(shader)).toBe(`${message}\n${Frames}`);
        expect(Logger.Error).toHaveBeenCalledWith("Offending line [2] in fragment code:     gl_FragColor = missingValue;");

        // Chrome (and Node.js) start the stack with the message
        const error = new Error(message);
        prepare.mockRejectedValue(error);
        expect(await getErrorTextAsync(shader)).toBe(error.stack);

        Object.defineProperty(error, "message", {
            get: () => {
                throw new Error("unreadable");
            },
        });
        expect(await getErrorTextAsync(shader)).toBe(error.stack);
    });

    it("has the message of an error thrown while the code of shader files is processed", async () => {
        EngineFunctionContext.loadFile = (_url, onSuccess) => {
            setTimeout(() => onSuccess("void main() {}"));
            return {} as any;
        };
        const processFinalCode = () => {
            throw CreateFramesOnlyError("processFinalCode failed");
        };

        expect(await getErrorTextAsync({ vertex: "./file", fragment: "./file" }, { processFinalCode })).toBe(`processFinalCode failed\n${Frames}`);
    });

    it("has the message of an error thrown while a compute effect is prepared", async () => {
        vi.spyOn(engine, "createComputePipelineContext").mockImplementation(() => {
            throw CreateFramesOnlyError("no compute shaders");
        });
        const onError = vi.fn();

        const effect = new ComputeEffect({ computeSource: "" }, { defines: "", onError } as unknown as IComputeEffectCreationOptions, engine);

        await vi.waitFor(() => expect(onError).toHaveBeenCalledExactlyOnceWith(effect, `no compute shaders\n${Frames}`));
    });
});
