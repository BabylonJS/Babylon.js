import { expect, it, onTestFinished, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinNativeEngine } from "core/Engines/thinNativeEngine";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { type AbstractEngine } from "core/Engines/abstractEngine";
import { Scene } from "core/scene";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Constants } from "core/Engines/constants";
import { Observable } from "core/Misc/observable";
import { GetTextureDataAsync } from "core/Misc/textureTools";

// The readback post process: its effect is ready once it is created, and the draw is recorded instead of run.
vi.mock("core/PostProcesses/postProcess.pure", async (importOriginal) => {
    const original = await importOriginal<typeof import("core/PostProcesses/postProcess.pure")>();
    return {
        ...original,
        PostProcess: class {
            public onEffectCreatedObservable = new Observable<unknown>();
            public constructor() {
                queueMicrotask(() =>
                    this.onEffectCreatedObservable.notifyObservers({
                        onCompileObservable: new Observable<void>(),
                        onErrorObservable: new Observable<void>(),
                        getCompilationError: () => "",
                        isReady: () => true,
                    })
                );
            }
            public dispose() {}
        },
    };
});

it("records the scissor rectangle in one object, and restores it and whether the test is enabled after a drawn readback", async () => {
    const engine = new NullEngine();
    // The scissor state WebGL has
    const gl = { enabled: false, box: [0, 0, 0, 0] };
    (engine as unknown as { _gl: object })._gl = {
        SCISSOR_TEST: 0x0c11,
        enable: () => (gl.enabled = true),
        disable: () => (gl.enabled = false),
        scissor: (...box: number[]) => (gl.box = box),
    };
    const scene = new Scene(engine);
    const texture = new RawTexture(new Uint8Array(64), 4, 4, Constants.TEXTUREFORMAT_RGBA, scene, false);
    texture.getInternalTexture()!.isReady = true;
    vi.spyOn(engine, "readPixels").mockResolvedValue(new Uint8Array(64));
    // The scissor state each readback draws with
    const atTheDraws: { enabled: boolean | undefined; gl: boolean }[] = [];
    vi.spyOn(scene.postProcessManager, "directRender").mockImplementation(() => {
        atTheDraws.push({ enabled: engine._scissorRectEnabled, gl: gl.enabled });
    });
    try {
        engine.enableScissor(1, 2, 3, 4);
        const rect = engine._scissorRect;
        engine.enableScissor(0, 0, 1, 1);
        expect(engine._scissorRect, "the object enableScissor records the rectangle in").toBe(rect);
        expect(rect).toEqual({ x: 0, y: 0, width: 1, height: 1 });

        // With the scissor test enabled, the readback draws without it, and enables it again on the same rectangle.
        await GetTextureDataAsync(texture, 4, 4, 0, 0, true);
        expect(atTheDraws).toEqual([{ enabled: false, gl: false }]);
        expect(engine._scissorRect).toBe(rect);
        expect(rect).toEqual({ x: 0, y: 0, width: 1, height: 1 });
        expect(engine._scissorRectEnabled).toBe(true);
        expect(gl).toEqual({ enabled: true, box: [0, 0, 1, 1] });

        // With the scissor test disabled, the readback leaves it disabled.
        engine.disableScissor();
        expect(engine._scissorRectEnabled).toBe(false);
        await GetTextureDataAsync(texture, 4, 4, 0, 0, true);
        expect(atTheDraws).toHaveLength(2);
        expect(atTheDraws[1]).toEqual({ enabled: false, gl: false });
        expect(engine._scissorRectEnabled).toBe(false);
        expect(gl.enabled).toBe(false);

        // Enabled again, the test is on the new rectangle, in the same object.
        engine.enableScissor(2, 3, 4, 5);
        expect(engine._scissorRect).toBe(rect);
        expect(rect).toEqual({ x: 2, y: 3, width: 4, height: 5 });
        expect(engine._scissorRectEnabled).toBe(true);
    } finally {
        scene.dispose();
        engine.dispose();
    }
});

it.each([
    [
        "the native engine",
        () => {
            vi.stubGlobal("_native", { Engine: { COMMAND_SETSCISSOR: 1 } });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            const engine = Object.create(ThinNativeEngine.prototype) as AbstractEngine & { _commandBufferEncoder: object };
            engine._commandBufferEncoder = { startEncodingCommand: () => {}, encodeCommandArgAsFloat32: () => {}, finishEncodingCommand: () => {} };
            return engine;
        },
    ],
    [
        "the WebGPU engine",
        () => {
            const engine = Object.create(WebGPUEngine.prototype) as AbstractEngine & { _scissorCached: object };
            engine._scissorCached = { x: 0, y: 0, z: 0, w: 0 };
            return engine;
        },
    ],
])("records the scissor rectangle of %s in one object, and whether the test is enabled", (_name, createEngine) => {
    const engine = createEngine();
    engine.enableScissor(1, 2, 3, 4);
    const rect = engine._scissorRect;
    expect(rect).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(engine._scissorRectEnabled).toBe(true);
    engine.disableScissor();
    expect(engine._scissorRectEnabled).toBe(false);
    engine.enableScissor(5, 6, 7, 8);
    expect(engine._scissorRect).toBe(rect);
    expect(rect).toEqual({ x: 5, y: 6, width: 7, height: 8 });
    expect(engine._scissorRectEnabled).toBe(true);
});
