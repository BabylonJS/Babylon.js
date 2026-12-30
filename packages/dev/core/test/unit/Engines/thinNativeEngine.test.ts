import { ThinNativeEngine } from "core/Engines/thinNativeEngine";
import { NativeEngine, RegisterNativeEngine } from "core/Engines/nativeEngine.pure";
import { NativeRenderTargetWrapper } from "core/Engines/Native/nativeRenderTargetWrapper";
import { DepthCullingState } from "core/States/depthCullingState";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { RegisterNativeEngineCubeTexture } from "core/Engines/Native/Extensions/nativeEngine.cubeTexture.pure";
import { CubeTexture } from "core/Materials/Textures/cubeTexture";
import { InternalTextureSource, type InternalTexture } from "core/Materials/Textures/internalTexture";
import { Constants } from "core/Engines/constants";
import { EngineStore } from "core/Engines/engineStore";
import { Logger } from "core/Misc/logger";
import { type IHardwareTextureWrapper } from "core/Materials/Textures/hardwareTextureWrapper";
import { SphericalPolynomial } from "core/Maths/sphericalPolynomial";
import { CubeMapToSphericalPolynomialTools } from "core/Misc/HighDynamicRange/cubemapToSphericalPolynomial";
import { Scene } from "core/scene";
import { RawTexture3D } from "core/Materials/Textures/rawTexture3D";
import { RawCubeTexture } from "core/Materials/Textures/rawCubeTexture";
import { AbstractEngine } from "core/Engines/abstractEngine";
import { RegisterEnginesExtensionsEngineRawTexture } from "core/Engines/Extensions/engine.rawTexture.pure";
import { _KTXTextureLoader } from "core/Materials/Textures/Loaders/ktxTextureLoader";
import { KhronosTextureContainer2 } from "core/Misc/khronosTextureContainer2";
import { FrameGraphRenderContext } from "core/FrameGraph/frameGraphRenderContext";
import { FrameGraphTextureManager } from "core/FrameGraph/frameGraphTextureManager";
import { HasStencilAspect, IsDepthTexture } from "core/Materials/Textures/textureHelper.functions";
import { _IblShadowsVoxelRenderer } from "core/Rendering/IBLShadows/iblShadowsVoxelRenderer.pure";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Nullable } from "core/types";
import { type IColor4Like } from "core/Maths/math.like";

type NativeFrameRequester = {
    requestAnimationFrame: (callback: () => void) => number;
};

type TestThinNativeEngine = {
    _engine: {
        requestAnimationFrame: (callback: () => void) => void;
    };
    _queueNewFrame: (callback: () => void, requester?: NativeFrameRequester) => number;
};

// Structurally typed so the test does not have to import the full Scene module.
type TestScene = {
    render: () => void;
};

type TestCommandScopeEngine = {
    _commandBufferEncoder: {
        beginCommandScope: () => void;
        endCommandScope: () => void;
    };
    _wrapSceneRenderWithCommandScope: (scene: TestScene) => void;
};

describe("ThinNativeEngine", () => {
    describe("dynamic textures", () => {
        it("coerces fractional canvas dimensions before allocating native texture data", () => {
            const thinNativeEngine = Object.create(ThinNativeEngine.prototype) as ThinNativeEngine;
            const createRawTexture = vi.spyOn(thinNativeEngine, "createRawTexture").mockReturnValue({} as InternalTexture);

            thinNativeEngine.createDynamicTexture(3379.2, 102.4, false, 3);

            const [data, width, height] = createRawTexture.mock.calls[0];
            expect(width).toBe(3379);
            expect(height).toBe(102);
            expect(data).toBeInstanceOf(Uint8Array);
            expect(data?.byteLength).toBe(3379 * 102 * 4);
        });
    });

    describe("anisotropic filtering", () => {
        it("clamps the anisotropic level to caps.maxAnisotropy", () => {
            const engine = Object.create(ThinNativeEngine.prototype) as {
                _caps: { maxAnisotropy: number };
                _commandBufferEncoder: object;
                _updateAnisotropicLevel: (texture: object) => void;
            };
            const encoded: number[] = [];
            vi.stubGlobal("_native", { Engine: {} });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            engine._caps = { maxAnisotropy: 1 };
            engine._commandBufferEncoder = {
                startEncodingCommand: () => {},
                encodeCommandArgAsNativeData: () => {},
                encodeCommandArgAsUInt32: (value: number) => encoded.push(value),
                finishEncodingCommand: () => {},
            };
            const internalTexture = { _hardwareTexture: { underlyingResource: {} } };

            engine._updateAnisotropicLevel({ anisotropicFilteringLevel: 4, getInternalTexture: () => internalTexture });

            expect(encoded).toEqual([1]);
        });
    });

    describe("render state", () => {
        it("starts with culling disabled and sends the first culling-enabled state", () => {
            RegisterNativeEngine();
            const engine = Object.create(NativeEngine.prototype) as {
                _cachedCulling: boolean;
                _commandBufferEncoder: object;
                _initializeNativeEngine: (adaptToDeviceRatio: boolean) => void;
                setState: (culling: boolean) => void;
            };
            vi.spyOn(ThinNativeEngine, "_createNativeDataStream").mockReturnValue({} as ReturnType<typeof ThinNativeEngine._createNativeDataStream>);
            vi.stubGlobal("_native", {
                Engine: class {
                    public static PROTOCOL_VERSION = -1;
                    public static COMMAND_SETSTATE = 100;
                    public setCommandDataStream() {}
                },
            });
            onTestFinished(() => {
                vi.unstubAllGlobals();
                vi.restoreAllMocks();
            });

            expect(() => engine._initializeNativeEngine(false)).toThrow("Protocol version mismatch");
            expect(engine._cachedCulling).toBe(false);

            const commands: number[][] = [];
            engine._commandBufferEncoder = {
                startEncodingCommand: (command: number) => commands.push([command]),
                encodeCommandArgAsUInt32: (value: number) => commands[commands.length - 1].push(value),
                encodeCommandArgAsFloat32: (value: number) => commands[commands.length - 1].push(value),
                finishEncodingCommand: () => {},
            };

            engine.setState(true);

            expect(commands).toEqual([[100, 1, 0, 0, 1, 0]]);
        });
    });

    describe("clear attachments", () => {
        // COMMAND_CLEAR2 uint32 arguments: [command, colorEnabled, depthEnabled, stencilEnabled, stencilValue, attachmentMask].
        const createClearEngine = (engineConstants: object, prototype: object = ThinNativeEngine.prototype) => {
            const engine = Object.create(prototype) as Pick<ThinNativeEngine, "clear" | "clearAttachments">;
            const commands: number[][] = [];
            Object.assign(engine, {
                _commandBufferEncoder: {
                    startEncodingCommand: (command: number) => commands.push([command]),
                    encodeCommandArgAsUInt32: (value: number) => commands[commands.length - 1].push(value),
                    encodeCommandArgAsFloat32: () => {},
                    finishEncodingCommand: () => {},
                },
            });
            vi.stubGlobal("_native", { Engine: { COMMAND_CLEAR: 1, COMMAND_CLEAR2: 2, ...engineConstants } });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            const clearMask = (index = commands.length - 1) => commands[index].at(-1);
            return { engine, commands, clearMask };
        };
        const color = { r: 0.25, g: 0, b: 0, a: 1 };

        it("flags only clears issued by clearAttachments with the native operation bit", () => {
            const { engine, clearMask } = createClearEngine({ CLEAR_ATTACHMENTS_OPERATION: 0x100 });

            engine.clearAttachments(color, [0, -1, 2], true, false);
            expect(clearMask()).toBe(0x105);

            engine.clear(color, true, false);
            expect(clearMask()).toBe(0x5);
        });

        it("disables the color clear for an all-skipped layout while still sending the operation bit", () => {
            const { engine, commands } = createClearEngine({ CLEAR_ATTACHMENTS_OPERATION: 0x100 });

            engine.clearAttachments(color, [-1, -1], true, true);

            expect(commands).toEqual([[2, 0, 1, 0, 0, 0x100]]);
        });

        it("applies the operation bit only to the first clear command encoded by an overridden clear", () => {
            class AuxiliaryClearEngine extends ThinNativeEngine {
                public override clear(color: Nullable<IColor4Like>, backBuffer: boolean, depth: boolean, stencil?: boolean, stencilClearValue?: number): void {
                    super.clear(color, backBuffer, depth, stencil, stencilClearValue);
                    super.clear(color, backBuffer, false);
                }
            }
            const { engine, commands, clearMask } = createClearEngine({ CLEAR_ATTACHMENTS_OPERATION: 0x100 }, AuxiliaryClearEngine.prototype);

            engine.clearAttachments(color, [1], true, false);

            expect(commands.length).toBe(2);
            expect(clearMask(0)).toBe(0x102);
            expect(clearMask(1)).toBe(0x2);
        });

        it("resets the operation bit when the clear throws", () => {
            const { engine, clearMask } = createClearEngine({ CLEAR_ATTACHMENTS_OPERATION: 0x100 });
            vi.spyOn(engine, "clear").mockImplementationOnce(() => {
                throw new Error("clear failed");
            });

            expect(() => engine.clearAttachments(color, [0], true, false)).toThrow("clear failed");
            engine.clear(color, true, false);
            expect(clearMask()).toBe(0x1);
        });

        it("sends the plain attachment mask when the native engine has no operation bit", () => {
            const { engine, clearMask } = createClearEngine({});

            engine.clearAttachments(color, [0, 1], true, false);
            expect(clearMask()).toBe(0x3);
        });
    });
    describe("host information", () => {
        it.each([
            { nativeIsMobile: true, initial: false, expected: true },
            { nativeIsMobile: false, initial: true, expected: false },
            { nativeIsMobile: undefined, initial: false, expected: false },
            { nativeIsMobile: undefined, initial: true, expected: true },
        ])("uses the runtime isMobile ($nativeIsMobile) and otherwise leaves hostInformation.isMobile ($initial) unchanged", ({ nativeIsMobile, initial, expected }) => {
            RegisterNativeEngine();
            const engine = Object.create(NativeEngine.prototype) as {
                hostInformation: { isMobile: boolean };
                _initializeNativeEngine: (adaptToDeviceRatio: boolean) => void;
            };
            engine.hostInformation = { isMobile: initial };
            vi.spyOn(ThinNativeEngine, "_createNativeDataStream").mockReturnValue({} as ReturnType<typeof ThinNativeEngine._createNativeDataStream>);
            // Reading PROTOCOL_VERSION throws a sentinel, so catching it proves initialization reached the protocol check.
            const protocolCheckReached = new Error("protocol check reached");
            vi.stubGlobal("_native", {
                Engine: class {
                    public static get PROTOCOL_VERSION(): number {
                        throw protocolCheckReached;
                    }
                    public isMobile = nativeIsMobile;
                    public setCommandDataStream() {}
                },
            });
            onTestFinished(() => {
                vi.unstubAllGlobals();
                vi.restoreAllMocks();
            });

            let error: unknown;
            try {
                engine._initializeNativeEngine(false);
            } catch (e) {
                error = e;
            }
            expect(error).toBe(protocolCheckReached);
            expect(engine.hostInformation.isMobile).toBe(expected);
        });
    });

    describe("alpha mode", () => {
        it.each([
            ["ALPHA_MIN", Constants.ALPHA_MIN, Constants.ALPHA_EQUATION_MIN],
            ["ALPHA_MAX", Constants.ALPHA_MAX, Constants.ALPHA_EQUATION_MAX],
        ])("encodes %s as ONEONE_ONEONE with its blend equation and restores ADD afterwards", (_name, mode, equation) => {
            const engine = Object.create(ThinNativeEngine.prototype) as {
                _alphaMode: number[];
                _alphaEquation: number[];
                _commandBufferEncoder: object;
                setAlphaMode: (mode: number) => void;
                setDepthWrite: (enable: boolean) => void;
            };
            const commands: number[][] = [];
            vi.stubGlobal("_native", {
                Engine: { COMMAND_SETBLENDMODE: 100, COMMAND_SETBLENDEQUATION: 101, ALPHA_ONEONE_ONEONE: 7, ALPHA_COMBINE: 2 },
            });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            engine._alphaMode = [];
            engine._alphaEquation = [];
            engine._commandBufferEncoder = {
                startEncodingCommand: (command: number) => commands.push([command]),
                encodeCommandArgAsUInt32: (value: number) => commands[commands.length - 1].push(value),
                finishEncodingCommand: () => {},
            };
            vi.spyOn(engine, "setDepthWrite").mockImplementation(() => {});

            engine.setAlphaMode(mode);
            engine.setAlphaMode(Constants.ALPHA_COMBINE);

            expect(commands).toEqual([
                [100, 7],
                [101, equation],
                [100, 2],
                [101, Constants.ALPHA_EQUATION_ADD],
            ]);
        });

        it.each([
            ["ALPHA_MIN", Constants.ALPHA_MIN],
            ["ALPHA_MAX", Constants.ALPHA_MAX],
        ])("rejects %s without encoding anything when the runtime lacks blend equations", (_name, mode) => {
            const engine = Object.create(ThinNativeEngine.prototype) as {
                _alphaMode: number[];
                _commandBufferEncoder: object;
                setAlphaMode: (mode: number) => void;
            };
            const startEncodingCommand = vi.fn();
            vi.stubGlobal("_native", { Engine: { COMMAND_SETBLENDMODE: 100, ALPHA_ONEONE_ONEONE: 7 } });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            engine._alphaMode = [];
            engine._commandBufferEncoder = { startEncodingCommand };

            expect(() => engine.setAlphaMode(mode)).toThrow(`Unsupported alpha mode: ${mode}`);
            expect(startEncodingCommand).not.toHaveBeenCalled();
            expect(engine._alphaMode[0]).toBeUndefined();
        });

        it("turns the depth write on again when it restores that no mode was set", () => {
            const engine = Object.create(ThinNativeEngine.prototype) as {
                _alphaMode: number[];
                _commandBufferEncoder: object;
                setAlphaMode: (mode: number) => void;
                setDepthWrite: (enable: boolean) => void;
            };
            const encodeCommandArgAsUInt32 = vi.fn();
            vi.stubGlobal("_native", { Engine: { COMMAND_SETBLENDMODE: 100, ALPHA_DISABLE: 0, ALPHA_COMBINE: 2 } });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            engine._alphaMode = [-1];
            engine._commandBufferEncoder = { startEncodingCommand: () => {}, encodeCommandArgAsUInt32, finishEncodingCommand: () => {} };
            const setDepthWrite = vi.spyOn(engine, "setDepthWrite").mockImplementation(() => {});

            engine.setAlphaMode(Constants.ALPHA_COMBINE);
            engine.setAlphaMode(-1);

            expect(encodeCommandArgAsUInt32.mock.calls).toEqual([[2], [0]]);
            expect(setDepthWrite.mock.calls).toEqual([[false], [true]]);
        });

        const createEngineWithBlendingOff = () => {
            const engine = Object.create(ThinNativeEngine.prototype) as {
                _alphaMode: number[];
                _depthWrite: boolean;
                _depthCullingState: DepthCullingState;
                _commandBufferEncoder: object;
                setAlphaMode: (mode: number, noDepthWriteChange?: boolean) => void;
                setDepthWrite: (enable: boolean) => void;
            };
            const commands: number[][] = [];
            vi.stubGlobal("_native", { Engine: { COMMAND_SETDEPTHWRITE: 103 } });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            engine._alphaMode = [Constants.ALPHA_DISABLE];
            engine._depthCullingState = new DepthCullingState();
            engine._commandBufferEncoder = {
                startEncodingCommand: (command: number) => commands.push([command]),
                encodeCommandArgAsUInt32: (value: number) => commands[commands.length - 1].push(value),
                finishEncodingCommand: () => {},
            };
            return { engine, commands };
        };

        it("turns the depth write on again when it restores that no mode was set while blending is already off", () => {
            const { engine, commands } = createEngineWithBlendingOff();
            engine.setDepthWrite(false);

            engine.setAlphaMode(-1, true);
            expect(commands).toEqual([[103, 0]]);

            engine.setAlphaMode(-1);
            expect(commands).toEqual([
                [103, 0],
                [103, 1],
            ]);
            expect(engine._depthWrite).toBe(true);
            expect(engine._depthCullingState.depthMask).toBe(true);
        });

        it("keeps the depth write of a full-screen pass off when blending is already off", () => {
            const { engine, commands } = createEngineWithBlendingOff();

            // The order of PostProcess.apply. Native can write depth without a depth test, so the pass would overwrite the depth of its target
            engine.setDepthWrite(false);
            engine.setAlphaMode(Constants.ALPHA_DISABLE);

            expect(commands).toEqual([[103, 0]]);
            expect(engine._depthWrite).toBe(false);
            expect(engine._depthCullingState.depthMask).toBe(false);
        });
    });

    describe("alpha to coverage", () => {
        type TestAlphaToCoverageEngine = {
            _alphaToCoverage: boolean;
            _commandBufferEncoder: object;
            getAlphaToCoverage: () => boolean;
            setAlphaToCoverage: (enable: boolean) => void;
        };

        it("encodes only state changes", () => {
            const engine = Object.create(ThinNativeEngine.prototype) as TestAlphaToCoverageEngine;
            const commands: number[][] = [];
            vi.stubGlobal("_native", { Engine: { COMMAND_SETALPHATOCOVERAGE: 102 } });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            engine._alphaToCoverage = false;
            engine._commandBufferEncoder = {
                startEncodingCommand: (command: number) => commands.push([command]),
                encodeCommandArgAsUInt32: (value: number) => commands[commands.length - 1].push(value),
                finishEncodingCommand: () => {},
            };

            engine.setAlphaToCoverage(false);
            engine.setAlphaToCoverage(true);
            engine.setAlphaToCoverage(true);
            expect(engine.getAlphaToCoverage()).toBe(true);
            engine.setAlphaToCoverage(false);

            expect(commands).toEqual([
                [102, 1],
                [102, 0],
            ]);
            expect(engine.getAlphaToCoverage()).toBe(false);
        });

        it("tracks the state without encoding when the runtime lacks alpha-to-coverage", () => {
            const engine = Object.create(ThinNativeEngine.prototype) as TestAlphaToCoverageEngine;
            const startEncodingCommand = vi.fn();
            vi.stubGlobal("_native", { Engine: {} });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            engine._alphaToCoverage = false;
            engine._commandBufferEncoder = { startEncodingCommand };

            engine.setAlphaToCoverage(true);

            expect(engine.getAlphaToCoverage()).toBe(true);
            expect(startEncodingCommand).not.toHaveBeenCalled();
        });

        it("initializes the state on the mixed-in NativeEngine", () => {
            RegisterNativeEngine();
            const engine = Object.create(NativeEngine.prototype) as TestAlphaToCoverageEngine & { _initializeNativeEngine: (adaptToDeviceRatio: boolean) => void };
            vi.spyOn(ThinNativeEngine, "_createNativeDataStream").mockReturnValue({} as ReturnType<typeof ThinNativeEngine._createNativeDataStream>);
            // A mismatched protocol version stops initialization once the render state is set up.
            vi.stubGlobal("_native", {
                Engine: class {
                    public static PROTOCOL_VERSION = -1;
                    public static COMMAND_SETALPHATOCOVERAGE = 102;
                    public setCommandDataStream() {}
                },
            });
            onTestFinished(() => {
                vi.unstubAllGlobals();
                vi.restoreAllMocks();
            });

            expect(() => engine._initializeNativeEngine(false)).toThrow("Protocol version mismatch");

            const startEncodingCommand = vi.fn();
            engine._commandBufferEncoder = { startEncodingCommand };
            expect(engine.getAlphaToCoverage()).toBe(false);
            engine.setAlphaToCoverage(false);
            expect(startEncodingCommand).not.toHaveBeenCalled();
        });
    });

    describe("render loop", () => {
        it("returns the custom animation frame request id", () => {
            const thinNativeEngine = Object.create(ThinNativeEngine.prototype) as TestThinNativeEngine;
            let nativeRequestUsed = false;
            let requestedCallback: (() => void) | undefined;
            const renderFunction = () => {};

            thinNativeEngine._engine = {
                requestAnimationFrame: () => {
                    nativeRequestUsed = true;
                },
            };

            const requestId = thinNativeEngine._queueNewFrame(renderFunction, {
                requestAnimationFrame: (callback: () => void) => {
                    requestedCallback = callback;
                    return 23;
                },
            });

            expect(requestId).toBe(23);
            expect(requestedCallback).toBe(renderFunction);
            expect(nativeRequestUsed).toBe(false);
        });
    });

    describe("command scope", () => {
        const createEngineWithEncoder = (useReadTexture2 = false) => {
            const engine = Object.create(ThinNativeEngine.prototype) as ThinNativeEngine;
            const commands: number[] = [];
            const submissions: number[][] = [];
            const readbackSubmissions: number[] = [];
            const read = () => {
                readbackSubmissions.push(submissions.length);
                return Promise.resolve(new ArrayBuffer(4));
            };
            vi.spyOn(ThinNativeEngine, "_createNativeDataStream").mockReturnValue({
                writeNativeData: (data: Uint32Array) => commands.push(...data),
                writeFloat32: (value: number) => commands.push(value),
            } as unknown as ReturnType<typeof ThinNativeEngine._createNativeDataStream>);
            vi.stubGlobal("_native", {
                Engine: class {
                    public static PROTOCOL_VERSION = -1;
                    public static COMMAND_SETSCISSOR = new Uint32Array([42]);
                    public readTexture = read;
                    public readTexture2 = useReadTexture2 ? read : undefined;
                    public setCommandDataStream() {}
                    public submitCommands() {
                        submissions.push(commands.splice(0));
                    }
                },
            });
            onTestFinished(() => {
                vi.unstubAllGlobals();
                vi.restoreAllMocks();
            });

            const internals = engine as unknown as { _initializeNativeEngine: (adaptToDeviceRatio: boolean) => void };
            expect(() => internals._initializeNativeEngine(false)).toThrow("Protocol version mismatch");
            return { engine, submissions, readbackSubmissions };
        };

        const createEngineWithScope = (onSubmit?: () => void) => {
            const engine = Object.create(ThinNativeEngine.prototype) as TestCommandScopeEngine;
            let active = false;

            engine._commandBufferEncoder = {
                beginCommandScope: () => {
                    if (active) {
                        throw new Error("Command scope already active.");
                    }
                    active = true;
                },
                endCommandScope: () => {
                    if (!active) {
                        throw new Error("Command scope is not active.");
                    }
                    active = false;
                    onSubmit?.();
                },
            };

            return engine;
        };

        it("submits commands immediately outside a scope and in order when the scope ends", () => {
            const { engine, submissions } = createEngineWithEncoder();

            engine.enableScissor(1, 2, 3, 4);
            engine.beginCommandScope();
            engine.enableScissor(5, 6, 7, 8);
            engine.disableScissor();
            expect(submissions).toEqual([[42, 1, 2, 3, 4]]);

            engine.endCommandScope();
            engine.enableScissor(9, 10, 11, 12);
            expect(submissions).toEqual([
                [42, 1, 2, 3, 4],
                [42, 5, 6, 7, 8, 42, 0, 0, 0, 0],
                [42, 9, 10, 11, 12],
            ]);
        });

        it.each([false, true])("orders a picking readback after the queued draws without closing the scene scope (readTexture2: %s)", async (useReadTexture2) => {
            const { engine, submissions, readbackSubmissions } = createEngineWithEncoder(useReadTexture2);
            const texture = { _hardwareTexture: { underlyingResource: {} } } as InternalTexture;
            let result: Promise<ArrayBufferView>;
            const scene = {
                render: () => {
                    engine.enableScissor(1, 2, 3, 4);
                    result = engine._readTexturePixels(texture, 1, 1, -1, 0, null, true);
                    engine.disableScissor();
                    expect(submissions).toEqual([[42, 1, 2, 3, 4]]);
                },
            };
            (engine as unknown as TestCommandScopeEngine)._wrapSceneRenderWithCommandScope(scene);
            scene.render();
            await result!;
            expect(readbackSubmissions).toEqual([1]);
            expect(submissions).toEqual([
                [42, 1, 2, 3, 4],
                [42, 0, 0, 0, 0],
            ]);
        });

        it("respects the readback flush opt-out and avoids submitting again outside a scope", async () => {
            const { engine, submissions, readbackSubmissions } = createEngineWithEncoder();
            const texture = { _hardwareTexture: { underlyingResource: {} } } as InternalTexture;
            engine.beginCommandScope();
            engine.enableScissor(1, 2, 3, 4);
            const unflushed = engine._readTexturePixels(texture, 1, 1, -1, 0, null, false);
            const flushed = engine._readTexturePixels(texture, 1, 1);
            engine.disableScissor();
            engine.endCommandScope();
            await Promise.all([unflushed, flushed, engine._readTexturePixels(texture, 1, 1)]);
            expect(readbackSubmissions).toEqual([0, 1, 2]);
            expect(submissions).toHaveLength(2);
        });

        it("rejects nested scopes, including scene renders, without ending the active scope", () => {
            const { engine, submissions } = createEngineWithEncoder();
            const render = vi.fn();
            const scene = { render };
            (engine as unknown as TestCommandScopeEngine)._wrapSceneRenderWithCommandScope(scene);

            engine.beginCommandScope();
            engine.enableScissor(1, 2, 3, 4);
            expect(() => engine.beginCommandScope()).toThrow("Command scope already active");
            expect(() => scene.render()).toThrow("Command scope already active");
            expect(render).not.toHaveBeenCalled();
            expect(submissions).toEqual([]);
            engine.endCommandScope();
            expect(submissions).toEqual([[42, 1, 2, 3, 4]]);
            expect(() => engine.endCommandScope()).toThrow("Command scope is not active");
        });

        it("continues to batch scene renders without an explicit scope", () => {
            const { engine, submissions } = createEngineWithEncoder();
            const scene = {
                render: () => {
                    engine.enableScissor(1, 2, 3, 4);
                    engine.disableScissor();
                },
            };
            (engine as unknown as TestCommandScopeEngine)._wrapSceneRenderWithCommandScope(scene);

            scene.render();
            expect(submissions).toEqual([[42, 1, 2, 3, 4, 42, 0, 0, 0, 0]]);
        });

        it("rejects ending a scene render's scope without submitting early", () => {
            const { engine, submissions } = createEngineWithEncoder();
            const scene = {
                render: () => {
                    engine.enableScissor(1, 2, 3, 4);
                    expect(() => engine.endCommandScope()).toThrow("Cannot end a command scope begun by Scene.render");
                    engine.disableScissor();
                    expect(submissions).toEqual([]);
                },
            };
            (engine as unknown as TestCommandScopeEngine)._wrapSceneRenderWithCommandScope(scene);

            scene.render();
            expect(submissions).toEqual([[42, 1, 2, 3, 4, 42, 0, 0, 0, 0]]);
            expect(() => engine.endCommandScope()).toThrow("Command scope is not active");
        });

        it("submits encoded commands after a render exception and permits later frames", () => {
            const { engine, submissions } = createEngineWithEncoder();
            const renderError = new Error("render failed");
            const scene = {
                render: () => {
                    engine.enableScissor(1, 2, 3, 4);
                    throw renderError;
                },
            };
            (engine as unknown as TestCommandScopeEngine)._wrapSceneRenderWithCommandScope(scene);

            expect(() => scene.render()).toThrow(renderError);
            engine.beginCommandScope();
            engine.disableScissor();
            engine.endCommandScope();
            expect(submissions).toEqual([
                [42, 1, 2, 3, 4],
                [42, 0, 0, 0, 0],
            ]);
        });

        it("allows scene-less callers to close a scope after an exception", () => {
            const { engine, submissions } = createEngineWithEncoder();
            const renderError = new Error("render failed");

            expect(() => {
                engine.beginCommandScope();
                try {
                    engine.enableScissor(1, 2, 3, 4);
                    throw renderError;
                } finally {
                    engine.endCommandScope();
                }
            }).toThrow(renderError);

            engine.beginCommandScope();
            engine.disableScissor();
            engine.endCommandScope();
            expect(submissions).toEqual([
                [42, 1, 2, 3, 4],
                [42, 0, 0, 0, 0],
            ]);
        });

        it("closes the scope even if native submission throws", () => {
            const { engine } = createEngineWithEncoder();
            const native = (engine as unknown as { _engine: { submitCommands: () => void } })._engine;
            const submitError = new Error("submit failed");
            vi.spyOn(native, "submitCommands").mockImplementationOnce(() => {
                throw submitError;
            });

            engine.beginCommandScope();
            expect(() => engine.endCommandScope()).toThrow(submitError);
            expect(() => engine.beginCommandScope()).not.toThrow();
            expect(() => engine.endCommandScope()).not.toThrow();
        });

        it("closes the command scope when the scene render throws, so later frames still work", () => {
            const engine = createEngineWithScope();
            const renderError = new Error("render failed");
            let shouldThrow = true;
            let renderCount = 0;

            const scene = {
                render: () => {
                    renderCount++;
                    if (shouldThrow) {
                        throw renderError;
                    }
                },
            };

            engine._wrapSceneRenderWithCommandScope(scene);

            // The original error must still reach the caller.
            expect(() => scene.render()).toThrow(renderError);

            // Without closing the scope, this second render would fail with
            // "Command scope already active." instead of running.
            shouldThrow = false;
            expect(() => scene.render()).not.toThrow();
            expect(renderCount).toBe(2);
        });

        it("does not let a failure closing the scope mask the render error", () => {
            const engine = createEngineWithScope(() => {
                throw new Error("submit failed");
            });
            const renderError = new Error("render failed");

            const scene = {
                render: () => {
                    throw renderError;
                },
            };

            engine._wrapSceneRenderWithCommandScope(scene);

            expect(() => scene.render()).toThrow(renderError);
        });

        it("propagates errors from closing the scope when the render succeeds", () => {
            const submitError = new Error("submit failed");
            const engine = createEngineWithScope(() => {
                throw submitError;
            });

            const scene = { render: () => {} };

            engine._wrapSceneRenderWithCommandScope(scene);

            expect(() => scene.render()).toThrow(submitError);
        });
    });

    describe("non-float vertex buffers", () => {
        it("draws with the new program of an effect that is compiled again when its vertex buffers are bound", async () => {
            RegisterNativeEngine();
            const programs: object[] = [];
            const deletedPrograms: object[] = [];
            const drawnPrograms: (object | null)[] = [];
            let currentProgram: object | null = null;
            let command: unknown[] = [];
            const createProgram = () => {
                const program = {};
                programs.push(program);
                return program;
            };
            vi.spyOn(ThinNativeEngine, "_createNativeDataStream").mockReturnValue({
                writeNativeData: (value: unknown) => command.push(value),
                writeUint32: (value: number) => command.push(value),
                writeInt32: (value: number) => command.push(value),
                writeFloat32: (value: number) => command.push(value),
            } as unknown as ReturnType<typeof ThinNativeEngine._createNativeDataStream>);
            const nativeEngine: Record<string, unknown> = {
                createProgram,
                createProgramAsync: (_vertexCode: string, _fragmentCode: string, onSuccess: () => void) => {
                    queueMicrotask(onSuccess);
                    return createProgram();
                },
                getUniforms: (_program: object, names: string[]) => names.map(() => null),
                getAttributes: (_program: object, names: string[]) => names.map((_name, index) => index),
                createVertexArray: () => ({}),
                createVertexBuffer: () => ({}),
                submitCommands: () => {
                    const [name, program] = command as [string, object];
                    command = [];
                    if (name === "COMMAND_SETPROGRAM") {
                        currentProgram = program;
                    } else if (name === "COMMAND_DELETEPROGRAM") {
                        deletedPrograms.push(program);
                    } else if (name === "COMMAND_DRAW") {
                        drawnPrograms.push(currentProgram);
                    }
                },
            };
            // The constants of the native engine are their names, and what the test does not look at does nothing
            const constants: Record<string, unknown> = { PROTOCOL_VERSION: (ThinNativeEngine as unknown as { PROTOCOL_VERSION: number }).PROTOCOL_VERSION };
            vi.stubGlobal("_native", {
                Engine: new Proxy(class {}, {
                    get: (_target, name) => constants[name as string] ?? String(name),
                    construct: () => new Proxy(nativeEngine, { get: (target, name) => target[name as string] ?? (() => {}) }),
                }),
            });
            vi.stubGlobal("window", { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} });
            const engine = new NativeEngine();
            onTestFinished(() => {
                engine.dispose();
                vi.unstubAllGlobals();
                vi.restoreAllMocks();
            });

            const source = "void main() {}";
            const effect = engine.createEffect({ vertexSource: source, fragmentSource: source }, [VertexBuffer.PositionKind], [], []);
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));
            const positions = new VertexBuffer(engine, new Int8Array(9), VertexBuffer.PositionKind, { type: VertexBuffer.BYTE, size: 3 });
            engine.enableEffect(effect);
            engine.bindBuffers({ [VertexBuffer.PositionKind]: positions }, null, effect);
            engine.drawArraysType(Constants.MATERIAL_TriangleFillMode, 0, 3);

            expect(programs).toHaveLength(2);
            expect(deletedPrograms).toEqual([programs[0]]);
            expect(drawnPrograms).toHaveLength(1);
            expect(drawnPrograms[0]).toBe(programs[1]);
        });
    });

    describe("cube textures", () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        type NativeCubeEngine = ThinNativeEngine & {
            _engine: {
                loadCubeTexture: ReturnType<typeof vi.fn>;
                getTextureWidth: (texture: unknown) => number;
                getTextureHeight: (texture: unknown) => number;
            };
            _internalTexturesCache: InternalTexture[];
            _getUseSRGBBuffer: (useSRGBBuffer: boolean, noMipmap: boolean) => boolean;
            _doNotHandleContextLost: boolean;
            _createHardwareTexture: () => IHardwareTextureWrapper;
            _loadFileAsync: (url: string, scene?: unknown, useArrayBuffer?: boolean) => Promise<ArrayBuffer>;
            createCubeTexture: ThinNativeEngine["createCubeTexture"];
            createPrefilteredCubeTexture: ThinNativeEngine["createPrefilteredCubeTexture"];
        };

        const createCubeEngine = (textureSize = 128) => {
            RegisterNativeEngineCubeTexture();

            const hardwareResource = { id: "native-cube" };
            const engine = Object.assign(Object.create(ThinNativeEngine.prototype), {
                _internalTexturesCache: [],
                _doNotHandleContextLost: true,
                _getUseSRGBBuffer: () => false,
                _createHardwareTexture: (): IHardwareTextureWrapper => ({
                    underlyingResource: hardwareResource,
                    setUsage() {},
                    set() {},
                    reset() {},
                    release() {},
                }),
                _engine: {
                    loadCubeTexture: vi.fn((_texture, _data, _generateMipMaps, _invertY, _srgb, onSuccess: (sp?: ArrayLike<number>) => void) => {
                        onSuccess(undefined);
                    }),
                    getTextureWidth: () => textureSize,
                    getTextureHeight: () => textureSize,
                },
                _loadFileAsync: vi.fn(async () => new ArrayBuffer(8)),
            }) as NativeCubeEngine;

            return engine;
        };

        const flushAsync = async () => {
            // Nested native load paths chain thenables (_loadFileAsync -> container parse -> onLoad).
            for (let i = 0; i < 10; i++) {
                await Promise.resolve();
            }
        };

        it("syncs width/height/base sizes and notifies onLoadedObservable for a buffer cube load", async () => {
            const engine = createCubeEngine(256);
            const onLoad = vi.fn();
            let loadedObserverCalls = 0;

            const texture = engine.createCubeTexture(
                "container.dds",
                null,
                null,
                true,
                onLoad,
                null,
                undefined,
                null,
                false,
                0,
                0,
                null,
                undefined,
                false,
                new Uint8Array([1, 2, 3, 4])
            );

            texture.onLoadedObservable.add(() => {
                loadedObserverCalls++;
            });

            await flushAsync();

            expect(engine._engine.loadCubeTexture).toHaveBeenCalledTimes(1);
            expect(engine._loadFileAsync).not.toHaveBeenCalled();
            expect(texture.width).toBe(256);
            expect(texture.height).toBe(256);
            expect(texture.baseWidth).toBe(256);
            expect(texture.baseHeight).toBe(256);
            expect(texture.isReady).toBe(true);
            expect(onLoad).toHaveBeenCalledTimes(1);
            expect(loadedObserverCalls).toBe(1);
            expect(texture.onLoadedObservable.hasObservers()).toBe(false);
        });

        it.each(["environment.dds", "environment.dds?version=1"])("loads a public DDS CubeTexture from a buffer at %s without fetching faces", async (url) => {
            const engine = createCubeEngine(256);
            const bytes = new Uint8Array([99, 1, 2, 3, 88]);
            const buffer = new DataView(bytes.buffer, 1, 3);
            const onLoad = vi.fn();
            const cube = new CubeTexture(url, engine, { buffer, onLoad });

            await flushAsync();

            expect(engine._loadFileAsync).not.toHaveBeenCalled();
            expect(engine._engine.loadCubeTexture).toHaveBeenCalledTimes(1);
            const data = engine._engine.loadCubeTexture.mock.calls[0][1] as Uint8Array[];
            expect(data).toHaveLength(1);
            expect(Array.from(data[0])).toEqual([1, 2, 3]);
            expect(data[0].buffer).toBe(bytes.buffer);
            expect(data[0].byteOffset).toBe(1);
            expect(cube.getSize()).toEqual({ width: 256, height: 256 });
            expect(cube.isReady()).toBe(true);
            expect(onLoad).toHaveBeenCalledTimes(1);
        });

        it.each([
            { extension: ".ktx", buffered: false },
            { extension: ".ktx", buffered: true },
            { extension: ".ktx2", buffered: false },
            { extension: ".ktx2", buffered: true },
        ])("keeps standard six-face routing for $extension (buffered=$buffered)", async ({ extension, buffered }) => {
            const engine = createCubeEngine();
            const url = `environment${extension}?version=1`;
            const buffer = buffered ? new Uint8Array([1, 2, 3, 4]) : undefined;
            const cube = new CubeTexture(url, engine, { buffer });

            await flushAsync();

            expect(engine._loadFileAsync).toHaveBeenCalledTimes(6);
            expect(engine._loadFileAsync).toHaveBeenNthCalledWith(1, `${url}_px.jpg`, undefined, true);
            expect(engine._loadFileAsync).toHaveBeenNthCalledWith(2, `${url}_nx.jpg`, undefined, true);
            expect(engine._loadFileAsync).not.toHaveBeenCalledWith(url, undefined, true);
            expect(engine._engine.loadCubeTexture.mock.calls[0][1]).toHaveLength(6);
            expect(cube.isReady()).toBe(true);
        });

        it("loads and rebuilds a public prefiltered DDS CubeTexture from its buffer without fetching", async () => {
            const engine = createCubeEngine(256);
            engine._doNotHandleContextLost = false;
            const bytes = new Uint8Array([99, 1, 2, 3, 88]);
            const buffer = new DataView(bytes.buffer, 1, 3);
            const onLoad = vi.fn();
            const cube = new CubeTexture("buffered-environment", engine, { prefiltered: true, forcedExtension: ".dds", buffer, onLoad });
            const texture = cube.getInternalTexture()!;

            await flushAsync();

            expect(engine._loadFileAsync).not.toHaveBeenCalled();
            expect(texture._buffer).toBe(buffer);
            expect(texture._source).toBe(InternalTextureSource.CubePrefiltered);
            expect(cube.getSize()).toEqual({ width: 256, height: 256 });
            expect(cube.isReady()).toBe(true);
            expect(onLoad).toHaveBeenCalledTimes(1);

            for (let rebuild = 0; rebuild < 2; rebuild++) {
                texture._rebuild();
                expect(cube.isReady()).toBe(false);

                await flushAsync();

                expect(cube.isReady()).toBe(true);
                expect(cube.getInternalTexture()).toBe(texture);
                expect(texture._buffer).toBe(buffer);
                expect(texture._source).toBe(InternalTextureSource.CubePrefiltered);
                expect(engine._internalTexturesCache).toEqual([texture]);
                expect(engine._loadFileAsync).not.toHaveBeenCalled();
            }

            expect(engine._engine.loadCubeTexture).toHaveBeenCalledTimes(3);
            for (const call of engine._engine.loadCubeTexture.mock.calls) {
                const data = call[1] as Uint8Array[];
                expect(data).toHaveLength(1);
                expect(Array.from(data[0])).toEqual([1, 2, 3]);
                expect(data[0].buffer).toBe(bytes.buffer);
                expect(data[0].byteOffset).toBe(buffer.byteOffset);
                expect(data[0].byteLength).toBe(buffer.byteLength);
            }
        });

        it.each([".ktx", ".ktx2"])("keeps standard face URLs for a forced %s extension", async (forcedExtension) => {
            const engine = createCubeEngine();
            const cube = new CubeTexture("environment.bin", engine, { forcedExtension });

            await flushAsync();

            expect(engine._loadFileAsync).toHaveBeenCalledTimes(6);
            expect(engine._loadFileAsync).toHaveBeenNthCalledWith(1, "environment.bin_px.jpg", undefined, true);
            expect(engine._loadFileAsync).toHaveBeenNthCalledWith(2, "environment.bin_nx.jpg", undefined, true);
            expect(engine._loadFileAsync).not.toHaveBeenCalledWith("environment.bin", undefined, true);
            expect(engine._engine.loadCubeTexture.mock.calls[0][1]).toHaveLength(6);
            expect(cube.isReady()).toBe(true);
        });

        it.each([".ktx", ".ktx2"])("rejects direct single-file %s cube loads, including supplied buffers", (extension) => {
            const engine = createCubeEngine();
            for (const buffer of [null, new Uint8Array([1, 2, 3, 4])]) {
                expect(() =>
                    engine.createCubeTexture(`environment${extension}`, null, null, false, null, null, undefined, null, false, 0, 0, null, undefined, false, buffer)
                ).toThrow("Cannot load cubemap because 6 files were not defined");
            }
            expect(engine._loadFileAsync).not.toHaveBeenCalled();
            expect(engine._engine.loadCubeTexture).not.toHaveBeenCalled();
        });

        it.each([".ktx", ".ktx2"])("rejects public prefiltered %s containers instead of adding a Native-only route", (extension) => {
            const engine = createCubeEngine();
            for (const forced of [false, true]) {
                for (const buffer of [undefined, new Uint8Array([1, 2, 3, 4])]) {
                    expect(
                        () =>
                            new CubeTexture(forced ? "environment.bin" : `environment${extension}`, engine, {
                                prefiltered: true,
                                forcedExtension: forced ? extension : undefined,
                                buffer,
                            })
                    ).toThrow("Cannot load cubemap because 6 files were not defined");
                }
            }
            expect(engine._loadFileAsync).not.toHaveBeenCalled();
            expect(engine._engine.loadCubeTexture).not.toHaveBeenCalled();
        });

        it("uses a supplied DDS buffer with a forced extension instead of fetching", async () => {
            const engine = createCubeEngine();
            const buffer = new Uint8Array([1, 2, 3, 4]);
            const cube = new CubeTexture("cached-environment", engine, { forcedExtension: ".dds", buffer });

            await flushAsync();

            expect(engine._loadFileAsync).not.toHaveBeenCalled();
            expect(engine._engine.loadCubeTexture.mock.calls[0][1]).toEqual([buffer]);
            expect(cube.isReady()).toBe(true);
        });

        const createEnvData = (includeIrradiance = false) => {
            // smallest .env: magic bytes, JSON manifest, null terminator, one byte per face of a 1x1 cube
            const manifest = JSON.stringify({
                version: 2,
                width: 1,
                imageType: "image/png",
                irradiance: includeIrradiance
                    ? {
                          x: [1, 2, 3],
                          y: [4, 5, 6],
                          z: [7, 8, 9],
                          xx: [10, 11, 12],
                          yy: [13, 14, 15],
                          zz: [16, 17, 18],
                          yz: [19, 20, 21],
                          zx: [22, 23, 24],
                          xy: [25, 26, 27],
                      }
                    : undefined,
                specular: { mipmaps: [0, 1, 2, 3, 4, 5].map((position) => ({ position, length: 1 })) },
            });
            const magic = [0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36];
            return new Uint8Array([...magic, ...Array.from(manifest, (c) => c.charCodeAt(0)), 0, 1, 2, 3, 4, 5, 6]).buffer;
        };

        it("exposes supplied ENV irradiance through the public texture", async () => {
            const engine = createCubeEngine(1);
            Object.assign(engine, { updateTextureSamplingMode: vi.fn() });
            Object.assign(engine._engine, {
                loadCubeTextureWithMips: vi.fn((_texture, _data, _invertY, _srgb, onSuccess: () => void) => onSuccess()),
            });

            const cube = new CubeTexture("environment", engine, { forcedExtension: ".env", buffer: new Uint8Array(createEnvData(true)) });
            await flushAsync();

            const polynomial = cube.sphericalPolynomial;
            const components = ["x", "y", "z", "xx", "yy", "zz", "yz", "zx", "xy"] as const;
            expect(cube.isReady()).toBe(true);
            expect(polynomial).toBe(cube.getInternalTexture()?._sphericalPolynomial);
            expect(components.flatMap((component) => polynomial?.[component].asArray())).toEqual(Array.from({ length: 27 }, (_, index) => index + 1));
        });

        it.each(["environment.env?v=1.2", "environment.ENV?v=1.2"])("loads the ENV of %s from that URL, not from face files", async (url) => {
            const engine = createCubeEngine(1);
            const loadFile = vi.fn((_url: string, onSuccess: (data: ArrayBuffer) => void) => onSuccess(createEnvData()));
            const loadCubeTextureWithMips = vi.fn((_texture, _data, _invertY, _srgb, onSuccess: () => void) => onSuccess());
            Object.assign(engine, { _loadFile: loadFile, updateTextureSamplingMode: vi.fn() });
            Object.assign(engine._engine, { loadCubeTextureWithMips });

            const cube = new CubeTexture(url, engine, { createPolynomials: false });
            await flushAsync();

            expect(loadFile).toHaveBeenCalledTimes(1);
            expect(loadFile.mock.calls[0][0]).toBe(url);
            expect(engine._loadFileAsync).not.toHaveBeenCalled();
            expect(loadCubeTextureWithMips).toHaveBeenCalledTimes(1);
            expect(loadCubeTextureWithMips.mock.calls[0][1]).toHaveLength(1);
            expect(cube.gammaSpace).toBe(false);
            expect(cube.isReady()).toBe(true);
        });

        it("loads environment.env?fallback=preview.basis as a linear RGBD ENV", async () => {
            const engine = createCubeEngine(1);
            const url = "environment.env?fallback=preview.basis";
            const loadFile = vi.fn((_url: string, onSuccess: (data: ArrayBuffer) => void) => onSuccess(createEnvData()));
            const loadCubeTextureWithMips = vi.fn((_texture, _data, _invertY, _srgb, onSuccess: () => void) => onSuccess());
            Object.assign(engine, { _loadFile: loadFile, updateTextureSamplingMode: vi.fn() });
            Object.assign(engine._engine, { loadCubeTextureWithMips });

            const cube = new CubeTexture(url, engine, { createPolynomials: false });
            await flushAsync();

            expect(loadFile).toHaveBeenCalledTimes(1);
            expect(loadFile.mock.calls[0][0]).toBe(url);
            expect(loadCubeTextureWithMips).toHaveBeenCalledTimes(1);
            expect(cube.isReady()).toBe(true);
            expect(cube.isRGBD).toBe(true);
            expect(cube.gammaSpace).toBe(false);
        });

        it("loads the DDS of environment.dds?v=1.2 from that URL, not from face files", async () => {
            const engine = createCubeEngine();
            const url = "environment.dds?v=1.2";

            const cube = new CubeTexture(url, engine, { createPolynomials: false });
            await flushAsync();

            expect(engine._loadFileAsync).toHaveBeenCalledTimes(1);
            expect(engine._loadFileAsync).toHaveBeenCalledWith(url, undefined, true);
            expect(engine._engine.loadCubeTexture.mock.calls[0][1]).toHaveLength(1);
            expect(cube.isReady()).toBe(true);
        });

        it("keeps six faces for a pathname that only starts like .env (sky.environment?v=1.2)", async () => {
            const engine = createCubeEngine();
            const url = "sky.environment?v=1.2";
            const cube = new CubeTexture(url, engine);

            await flushAsync();

            expect(engine._loadFileAsync).toHaveBeenCalledTimes(6);
            expect(engine._loadFileAsync).toHaveBeenNthCalledWith(1, `${url}_px.jpg`, undefined, true);
            expect(engine._engine.loadCubeTexture.mock.calls[0][1]).toHaveLength(6);
            expect(cube.gammaSpace).toBe(true);
            expect(cube.isReady()).toBe(true);
        });

        it("preserves explicit six-face loading for a KTX root", async () => {
            const engine = createCubeEngine();
            const files = ["px.ktx", "py.ktx", "pz.ktx", "nx.ktx", "ny.ktx", "nz.ktx"];
            const cube = new CubeTexture("skybox.ktx", engine, { files });

            await flushAsync();

            expect(engine._loadFileAsync).toHaveBeenCalledTimes(6);
            expect(engine._loadFileAsync).toHaveBeenNthCalledWith(1, "px.ktx", undefined, true);
            expect(engine._loadFileAsync).toHaveBeenNthCalledWith(2, "nx.ktx", undefined, true);
            expect(engine._engine.loadCubeTexture.mock.calls[0][1]).toHaveLength(6);
            expect(cube.isReady()).toBe(true);
        });

        it("makes an immediately cloned six-face environment ready without lazy Native readback", async () => {
            const engine = createCubeEngine(128);
            const sceneEngine = new NullEngine();
            const scene = new Scene(sceneEngine);
            onTestFinished(() => {
                scene.environmentTexture = null;
                scene.dispose();
                sceneEngine.dispose();
            });
            const computePolynomial = vi
                .spyOn(CubeMapToSphericalPolynomialTools, "ConvertCubeMapTextureToSphericalPolynomial")
                .mockReturnValue(new Promise<SphericalPolynomial>(() => {}));
            const cube = new CubeTexture("skybox", engine);
            const clone = cube.clone();
            scene.environmentTexture = clone;
            const texture = cube.getInternalTexture()!;
            const observer = vi.fn(() => ({
                size: clone.getSize(),
                polynomial: scene.environmentTexture!.sphericalPolynomial,
            }));
            clone.onLoadObservable.add(observer);

            expect(clone.getInternalTexture()).toBe(texture);
            expect(clone.isReady()).toBe(false);

            await flushAsync();

            expect(engine._loadFileAsync).toHaveBeenCalledTimes(6);
            expect(engine._loadFileAsync).toHaveBeenNthCalledWith(1, "skybox_px.jpg", undefined, true);
            expect(engine._loadFileAsync).toHaveBeenNthCalledWith(2, "skybox_nx.jpg", undefined, true);
            expect(engine._engine.loadCubeTexture.mock.calls[0][1]).toHaveLength(6);
            expect(clone.isReady()).toBe(true);
            expect(observer).toHaveBeenCalledTimes(1);
            expect(observer.mock.results[0].value).toEqual({
                size: { width: 128, height: 128 },
                polynomial: new SphericalPolynomial(),
            });
            expect(computePolynomial).not.toHaveBeenCalled();
            expect(texture._sphericalPolynomialPromise).toBeNull();
            expect(engine._internalTexturesCache).toEqual([texture]);
        });

        it.each([false, true])("falls back when Native supplies no prefiltered polynomial (createPolynomials=%s)", async (createPolynomials) => {
            const engine = createCubeEngine(64);
            const onLoad = vi.fn();

            const texture = engine.createPrefilteredCubeTexture("prefiltered.dds", null, 0.8, 0, onLoad, null, undefined, null, createPolynomials);

            await flushAsync();

            expect(texture._source).toBe(InternalTextureSource.CubePrefiltered);
            expect(texture._sphericalPolynomial).toEqual(new SphericalPolynomial());
            expect(onLoad).toHaveBeenCalledWith(texture);
            expect(texture.width).toBe(64);
            expect(texture.baseWidth).toBe(64);
        });

        it.each([false, true])("exposes complete prefiltered state to load observers (createPolynomials=%s)", async (createPolynomials) => {
            const engine = createCubeEngine(64);
            const coefficients = Array.from({ length: 27 }, (_, index) => index + 1);
            engine._engine.loadCubeTexture.mockImplementation((_texture, _data, _generateMipMaps, _invertY, _srgb, onSuccess: (sp: ArrayLike<number>) => void) => {
                onSuccess(coefficients);
            });
            const computePolynomial = vi.spyOn(CubeMapToSphericalPolynomialTools, "ConvertCubeMapTextureToSphericalPolynomial").mockReturnValue(null);
            const onLoad = vi.fn();
            const cube = new CubeTexture("prefiltered.dds", engine, { prefiltered: true, createPolynomials, onLoad });
            const texture = cube.getInternalTexture()!;
            const observer = vi.fn((loadedCube: CubeTexture) => ({
                source: loadedCube.getInternalTexture()?._source,
                ready: loadedCube.getInternalTexture()?.isReady,
                polynomial: loadedCube.sphericalPolynomial,
            }));
            cube.onLoadObservable.add(observer);

            await flushAsync();

            expect(observer).toHaveBeenCalledTimes(1);
            expect(observer.mock.calls[0][0]).toBe(cube);
            const observed = observer.mock.results[0].value;
            expect(observed).toEqual({
                source: InternalTextureSource.CubePrefiltered,
                ready: true,
                polynomial: expect.any(SphericalPolynomial),
            });
            const components = ["x", "y", "z", "xx", "yy", "zz", "yz", "zx", "xy"] as const;
            const observedCoefficients = components.flatMap((component) => observed.polynomial?.[component].asArray());
            expect(observedCoefficients).toEqual(createPolynomials ? coefficients : new Array(27).fill(0));
            expect(computePolynomial).not.toHaveBeenCalled();
            expect(texture._sphericalPolynomialPromise).toBeNull();
            expect(onLoad).toHaveBeenCalledTimes(1);
            expect(onLoad).toHaveBeenCalledWith(texture);
            expect(observer.mock.invocationCallOrder[0]).toBeLessThan(onLoad.mock.invocationCallOrder[0]);
            expect(texture.onLoadedObservable.hasObservers()).toBe(false);
            expect(engine._internalTexturesCache).toEqual([texture]);
        });
    });

    describe("layered render targets", () => {
        beforeEach(() => {
            // Native enum constants are only read to be passed through to the mocked native engine.
            vi.stubGlobal("_native", { Engine: new Proxy({}, { get: (_target, name) => String(name) }) });
        });

        afterEach(() => {
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
        });

        type FakeFramebuffer = { id: number; texture: unknown; layer: number | undefined; depth: boolean; stencil: boolean; samples: number };

        const createLayeredEngine = () => {
            let nextFramebufferId = 0;
            let nextTextureId = 0;
            const created: FakeFramebuffer[] = [];
            const released: FakeFramebuffer[] = [];
            const nativeEngine = {
                initializeTexture: vi.fn(),
                setTextureSampling: vi.fn(),
                getTextureWidth: () => 64,
                getTextureHeight: () => 64,
                createFrameBuffer: vi.fn(
                    (texture: unknown, _width: number, _height: number, stencil: boolean, depth: boolean, samples: number, layer?: number): FakeFramebuffer => {
                        const framebuffer = { id: nextFramebufferId++, texture, layer, depth, stencil, samples };
                        created.push(framebuffer);
                        return framebuffer;
                    }
                ),
            };
            const engine = Object.assign(Object.create(ThinNativeEngine.prototype), {
                _engine: nativeEngine,
                _caps: { textureFloatLinearFiltering: true, textureHalfFloatLinearFiltering: true, textureFloat: true, supportSRGBBuffers: true },
                _internalTexturesCache: [],
                _renderTargetWrapperCache: [],
                _getUseSRGBBuffer: () => false,
                _createHardwareTexture: (): IHardwareTextureWrapper => ({
                    underlyingResource: { id: `texture-${nextTextureId++}` },
                    setUsage() {},
                    set() {},
                    reset() {},
                    release() {},
                }),
                _setTextureSampling: () => {},
                _releaseFramebufferObjects: (framebuffer: FakeFramebuffer | null) => {
                    if (framebuffer) {
                        released.push(framebuffer);
                    }
                },
            }) as ThinNativeEngine;

            return { engine, nativeEngine, created, released };
        };

        const expectReleasedOnce = (released: FakeFramebuffer[], framebuffers: FakeFramebuffer[]) => {
            for (const framebuffer of framebuffers) {
                expect(released.filter((candidate) => candidate === framebuffer)).toHaveLength(1);
            }
        };

        it("rebuilds every layer framebuffer against a replaced wrapped native array texture", () => {
            const { engine, released } = createLayeredEngine();
            (engine as any)._engine.getTextureLayerCount = () => 3;
            const wrapped = engine.wrapNativeTexture({ id: "external-array" } as any);
            wrapped.is2DArray = true;
            wrapped.depth = 3;
            const rtWrapper = engine.createRenderTargetTexture(
                { width: 64, height: 64, layers: 3 },
                {
                    colorAttachment: wrapped,
                    generateDepthBuffer: true,
                }
            ) as NativeRenderTargetWrapper;
            const previous = [...(rtWrapper._framebuffers as unknown as FakeFramebuffer[])];
            const replacement = { id: "external-array-2" };

            engine.updateWrappedNativeTexture(wrapped, replacement as any);

            const rebuilt = rtWrapper._framebuffers as unknown as FakeFramebuffer[];
            expect(rebuilt.map((framebuffer) => [framebuffer.texture, framebuffer.layer, framebuffer.depth])).toEqual([0, 1, 2].map((layer) => [replacement, layer, true]));
            expectReleasedOnce(released, previous);
            expect(released).toHaveLength(previous.length);
            expect(rtWrapper._framebuffer).toBe(rebuilt[0]);

            const bind = vi.spyOn(engine as any, "_bindUnboundFramebuffer").mockImplementation(() => {});
            vi.spyOn(engine, "setViewport").mockImplementation(() => {});
            for (const layer of [0, 1, 2]) {
                engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, undefined, 0, layer);
                const bound = bind.mock.lastCall![0] as unknown as FakeFramebuffer;
                expect(bound).toBe(rebuilt[layer]);
                expect(bound.texture).toBe(replacement);
                expect(bound.layer).toBe(layer);
                expect(released).not.toContain(bound);
            }
        });
    });
    describe("render target lifetime and layout", () => {
        beforeEach(() => {
            // Native enum constants are only read to be passed through to the mocked native engine.
            vi.stubGlobal("_native", { Engine: new Proxy({}, { get: (_target, name) => String(name) }) });
        });

        afterEach(() => {
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
        });

        type FakeFramebuffer = {
            id: number;
            colors: unknown[];
            layers: number[] | undefined;
            depth: boolean;
            stencil: boolean;
            samples: number;
            explicitDepth: unknown;
            multi: boolean;
        };

        const createEngine = (options: { multiFrameBuffer?: boolean; multisampledMipmaps?: boolean; shareGeneratedDepth?: boolean } = {}) => {
            let nextFramebufferId = 0;
            let nextTextureId = 0;
            const created: FakeFramebuffer[] = [];
            const released: FakeFramebuffer[] = [];
            const releasedTextures: unknown[] = [];
            const commands: unknown[][] = [];
            const nativeEngine: Record<string, any> = {
                supportsMultisampledMipmaps: options.multisampledMipmaps,
                initializeTexture: vi.fn(),
                loadRawTexture: vi.fn(),
                loadRawTexture3D: vi.fn(),
                loadRawTexture2DArray: vi.fn(),
                updateTextureData: vi.fn(),
                deleteTexture: vi.fn(),
                getTextureWidth: () => 64,
                getTextureHeight: () => 64,
                createFrameBuffer: vi.fn(
                    (texture: unknown, _width: number, _height: number, stencil: boolean, depth: boolean, samples: number, layer?: number): FakeFramebuffer => {
                        const framebuffer = {
                            id: nextFramebufferId++,
                            colors: texture ? [texture] : [],
                            layers: layer === undefined ? undefined : [layer],
                            depth,
                            stencil,
                            samples,
                            explicitDepth: undefined,
                            multi: false,
                        };
                        created.push(framebuffer);
                        return framebuffer;
                    }
                ),
            };
            if (options.multiFrameBuffer !== false) {
                nativeEngine.createMultiFrameBuffer = vi.fn(
                    (colors: unknown[], _width: number, _height: number, stencil: boolean, depth: boolean, samples: number, layers?: number[], explicitDepth?: unknown) => {
                        const framebuffer = { id: nextFramebufferId++, colors, layers, depth, stencil, samples, explicitDepth, multi: true };
                        created.push(framebuffer);
                        return framebuffer;
                    }
                );
            }
            if (options.shareGeneratedDepth) {
                const sharedDepthOwners = new Set<FakeFramebuffer>();
                nativeEngine.shareFrameBufferDepthStencil = vi.fn((framebuffer: FakeFramebuffer, _texture: unknown) => {
                    if (!(framebuffer.depth || framebuffer.stencil) || framebuffer.explicitDepth || sharedDepthOwners.has(framebuffer)) {
                        return false;
                    }
                    sharedDepthOwners.add(framebuffer);
                    return true;
                });
            }
            let currentCommand: unknown[] = [];
            const engine = Object.assign(Object.create(ThinNativeEngine.prototype), {
                _engine: nativeEngine,
                _caps: { textureFloatLinearFiltering: true, textureHalfFloatLinearFiltering: true, textureFloat: true, supportSRGBBuffers: true },
                _internalTexturesCache: [],
                _renderTargetWrapperCache: [],
                _frameGraphFramebufferRefCount: new Map(),
                _doNotHandleContextLost: false,
                _getUseSRGBBuffer: (useSRGBBuffer: boolean) => useSRGBBuffer,
                _createHardwareTexture: (): IHardwareTextureWrapper => {
                    const resource = { id: `texture-${nextTextureId++}` };
                    return {
                        underlyingResource: resource,
                        setUsage() {},
                        set() {},
                        reset() {},
                        release() {
                            releasedTextures.push(resource);
                        },
                    };
                },
                _setTextureSampling: () => {},
                _loadFile: vi.fn((_url: string, onSuccess: (data: ArrayBuffer) => void) => onSuccess(new ArrayBuffer(8))),
                _commandBufferEncoder: {
                    startEncodingCommand: (command: unknown) => {
                        currentCommand = [command];
                    },
                    encodeCommandArgAsNativeData: (arg: unknown) => currentCommand.push(arg),
                    encodeCommandArgAsUInt32: (arg: unknown) => currentCommand.push(arg),
                    finishEncodingCommand: () => commands.push(currentCommand),
                },
                _boundUniforms: [{ id: "uniform-0" }],
            }) as ThinNativeEngine;
            // Record releases but keep the real frame graph reference counting.
            const releaseFramebuffer = ThinNativeEngine.prototype._releaseFramebufferObjects;
            (engine as any)._releaseFramebufferObjects = function (framebuffer: FakeFramebuffer | null) {
                if (framebuffer) {
                    released.push(framebuffer);
                }
                releaseFramebuffer.call(this, framebuffer as any);
            };
            const bind = vi.spyOn(engine as any, "_bindUnboundFramebuffer").mockImplementation(() => {});
            const setViewport = vi.spyOn(engine, "setViewport").mockImplementation(() => {});
            const bound = () => bind.mock.lastCall![0] as unknown as FakeFramebuffer;

            return { engine, nativeEngine, created, released, releasedTextures, commands, bound, setViewport };
        };

        const resourceOf = (texture: InternalTexture) => texture._hardwareTexture!.underlyingResource;
        const rebuildGraphicsResources = (engine: ThinNativeEngine) => {
            Object.assign(engine as any, {
                wipeCaches: vi.fn(),
                _rebuildEffects: vi.fn(),
                _rebuildComputeEffects: vi.fn(),
                _rebuildBuffers: vi.fn(),
                _rebuildInternalTextures: vi.fn(),
                _rebuildTextures: vi.fn(),
                _rebuildRenderTargetWrappers: () => {
                    for (const wrapper of [...engine._renderTargetWrapperCache]) {
                        wrapper._rebuild();
                    }
                },
            });
            (engine as any)._rebuildGraphicsResources();
        };
        const flushAsync = async () => {
            for (let i = 0; i < 5; i++) {
                await Promise.resolve();
            }
        };

        it("falls back to a single-attachment framebuffer when the runtime lacks createMultiFrameBuffer", () => {
            const { engine, nativeEngine } = createEngine({ multiFrameBuffer: false });
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            const rtWrapper = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 2 }) as NativeRenderTargetWrapper;

            expect(nativeEngine.createFrameBuffer).toHaveBeenCalledTimes(1);
            expect((rtWrapper._framebuffer as unknown as FakeFramebuffer).colors).toEqual([resourceOf(rtWrapper.textures![0])]);
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("createMultiFrameBuffer is not supported"), 1);
        });

        it.each([false, true])("forwards MRT mip generation policy (%s) when creating and changing samples", (generateMipMaps) => {
            const { engine, nativeEngine } = createEngine({ multisampledMipmaps: true });
            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 2, createMipMaps: true, generateMipMaps, generateDepthBuffer: false }
            ) as NativeRenderTargetWrapper;

            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([generateMipMaps, generateMipMaps]);
            expect(nativeEngine.initializeTexture.mock.calls.every((call: unknown[]) => call[3] === true)).toBe(true);

            engine.updateMultipleRenderTargetTextureSampleCount(rtWrapper, 4);

            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([generateMipMaps, generateMipMaps]);
            expect(nativeEngine.initializeTexture.mock.calls.every((call: unknown[]) => call[3] === true)).toBe(true);
        });

        it.each([false, true])("forwards the first attachment's mip policy (%s) in the legacy fallback", (generateMipMaps) => {
            const { engine, nativeEngine } = createEngine({ multiFrameBuffer: false });
            vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const rtWrapper = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 2, createMipMaps: true, generateMipMaps, generateDepthBuffer: false });

            expect(nativeEngine.createFrameBuffer.mock.lastCall).toEqual([resourceOf(rtWrapper.textures![0]), 64, 64, false, false, 1, undefined, undefined, generateMipMaps]);
        });

        it("preserves each replacement attachment's mip policy in a regular MRT", () => {
            const { engine, nativeEngine } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 2, createMipMaps: true, generateMipMaps: false }
            ) as NativeRenderTargetWrapper;
            const replacement = engine._createInternalTexture({ width: 64, height: 64 }, { generateMipMaps: true });

            rtWrapper.setTexture(replacement, 1, false);

            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([false, true]);
            rtWrapper.createDepthStencilTexture();
            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([false, true]);
        });

        it.each([1, 2])("includes mip policy in the shared frame graph cache for %s color attachments", (textureCount) => {
            const { engine, nativeEngine, bound } = createEngine();
            const textures = Array.from({ length: textureCount }, () => engine._createInternalTexture({ width: 64, height: 64 }, { createMipMaps: true, generateMipMaps: false }));
            const createTarget = () => {
                const target = engine.createMultipleRenderTarget(
                    { width: 64, height: 64 },
                    { textureCount, dontCreateTextures: true, generateDepthBuffer: false }
                ) as NativeRenderTargetWrapper;
                textures.forEach((texture, index) => target.setTexture(texture, index, false));
                return target;
            };
            const mipFlags = () => (textureCount === 1 ? [nativeEngine.createFrameBuffer.mock.lastCall![8]] : nativeEngine.createMultiFrameBuffer.mock.lastCall![8]);

            engine.bindFramebuffer(createTarget());
            const first = bound();
            expect(mipFlags()).toEqual(new Array(textureCount).fill(false));
            textures[textureCount - 1].generateMipMaps = true;

            engine.bindFramebuffer(createTarget());

            const updated = bound();
            expect(updated).not.toBe(first);
            expect(mipFlags()).toEqual(textures.map((texture) => texture.generateMipMaps));
            engine.bindFramebuffer(createTarget());
            expect(bound()).toBe(updated);
        });

        it.each([1, 2])("revalidates retained frame graph mip policies without reacquiring unchanged framebuffers (%s colors)", (textureCount) => {
            const { engine, nativeEngine, bound } = createEngine();
            const target = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount, dontCreateTextures: true, generateDepthBuffer: false }
            ) as NativeRenderTargetWrapper;
            for (let i = 0; i < textureCount; i++) {
                target.setTexture(engine._createInternalTexture({ width: 64, height: 64 }, { createMipMaps: true, generateMipMaps: true }), i, false);
            }
            const references = () => (engine as any)._frameGraphFramebufferRefCount.get(bound()).count;

            engine.bindFramebuffer(target);
            const first = bound();
            engine.bindFramebuffer(target);
            expect(bound()).toBe(first);
            expect(references()).toBe(1);

            target.textures![textureCount - 1].generateMipMaps = false;
            engine.bindFramebuffer(target);
            const updated = bound();
            expect(updated).not.toBe(first);
            expect(textureCount === 1 ? [nativeEngine.createFrameBuffer.mock.lastCall![8]] : nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual(
                target.textures!.map((texture) => texture.generateMipMaps)
            );
            engine.bindFramebuffer(target);
            expect(bound()).toBe(updated);
            expect(references()).toBe(1);
        });

        it.each([1, 2])("keeps retained frame graph wrappers sharing after mip policy changes (%s colors)", (textureCount) => {
            const { engine, created, commands, bound } = createEngine();
            const references = Reflect.get(engine, "_frameGraphFramebufferRefCount") as Map<FakeFramebuffer, { count: number }>;
            const textures = Array.from({ length: textureCount }, () => engine._createInternalTexture({ width: 64, height: 64 }, { createMipMaps: true, generateMipMaps: false }));
            const hardwareTexture = textures[0]._hardwareTexture!;
            const createTarget = () => {
                const target = engine.createMultipleRenderTarget(
                    { width: 64, height: 64 },
                    { textureCount, dontCreateTextures: true, generateDepthBuffer: false }
                ) as NativeRenderTargetWrapper;
                textures.forEach((texture, index) => {
                    texture.incrementReferences();
                    target.setTexture(texture, index, false);
                });
                return target;
            };
            const firstTarget = createTarget();
            const secondTarget = createTarget();

            engine.bindFramebuffer(firstTarget);
            const previous = bound();
            engine.bindFramebuffer(secondTarget);
            expect(bound()).toBe(previous);
            expect(references.get(previous)?.count).toBe(2);

            textures[textureCount - 1].generateMipMaps = true;
            engine.bindFramebuffer(firstTarget);
            const replacement = bound();
            expect(replacement).not.toBe(previous);
            expect(references.get(previous)?.count).toBe(1);
            expect(references.get(replacement)?.count).toBe(1);

            engine.bindFramebuffer(secondTarget);

            expect(bound()).toBe(replacement);
            expect(created).toHaveLength(2);
            expect(references.get(replacement)?.count).toBe(2);
            expect(references.has(previous)).toBe(false);
            const deletes = (framebuffer: FakeFramebuffer) => commands.filter((command) => command[0] === "COMMAND_DELETEFRAMEBUFFER" && command[1] === framebuffer);
            expect(deletes(previous)).toHaveLength(1);

            firstTarget.dispose();
            expect(references.get(replacement)?.count).toBe(1);
            expect(deletes(replacement)).toHaveLength(0);
            engine.bindFramebuffer(secondTarget);
            expect(bound()).toBe(replacement);
            expect(references.get(replacement)?.count).toBe(1);

            secondTarget.dispose();
            expect(references.has(replacement)).toBe(false);
            expect(deletes(replacement)).toHaveLength(1);
            expect(Reflect.get(hardwareTexture, "_frameGraphFramebuffer")).toBeNull();
            textures.forEach((texture) => texture.dispose());
        });

        it("encodes explicit mip generation for allocation-only textures without enabling automatic generation", () => {
            const { engine, commands } = createEngine();
            const texture = engine._createInternalTexture({ width: 64, height: 64 }, { createMipMaps: true, generateMipMaps: false });
            const context = Object.assign(Object.create(FrameGraphRenderContext.prototype), {
                _engine: engine,
                _currentRenderTarget: { renderTargetWrapper: { textures: [texture] } },
            }) as FrameGraphRenderContext;

            context.generateMipMaps();

            expect(commands).toContainEqual(["COMMAND_GENERATEMIPMAPS", resourceOf(texture)]);
            expect(texture.generateMipMaps).toBe(false);
        });

        it("queues texture deletes in the command stream behind earlier commands", () => {
            const { engine, nativeEngine, commands } = createEngine();
            const native = [{ id: "native-0" }, { id: "native-1" }];
            nativeEngine.createTexture = vi.fn().mockReturnValueOnce(native[0]).mockReturnValueOnce(native[1]);
            const hardwareTexture = ThinNativeEngine.prototype._createHardwareTexture.call(engine);
            const wrapped = ThinNativeEngine.prototype._createHardwareTexture.call(engine);
            commands.push(["DRAW"]);

            hardwareTexture.release();
            (engine as any)._deleteTexture(wrapped);

            expect(commands).toEqual([["DRAW"], ["COMMAND_DELETETEXTURE", native[0]], ["COMMAND_DELETETEXTURE", native[1]]]);
            expect(nativeEngine.deleteTexture).not.toHaveBeenCalled();
            expect(hardwareTexture.underlyingResource).toBeNull();
        });

        it("deletes textures immediately when the runtime lacks the delete command", () => {
            vi.stubGlobal("_native", { Engine: new Proxy({}, { get: (_target, name) => (name === "COMMAND_DELETETEXTURE" ? undefined : String(name)) }) });
            const { engine, nativeEngine, commands } = createEngine();
            const native = { id: "native" };
            nativeEngine.createTexture = vi.fn(() => native);

            ThinNativeEngine.prototype._createHardwareTexture.call(engine).release();

            expect(nativeEngine.deleteTexture).toHaveBeenCalledWith(native);
            expect(commands).toEqual([]);
        });

        it("reports the legacy resolve fallback when explicit generation is unavailable", () => {
            vi.stubGlobal("_native", { Engine: {} });
            const { engine } = createEngine();
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const texture = engine._createInternalTexture({ width: 64, height: 64 }, { createMipMaps: true, generateMipMaps: false });

            engine.generateMipmaps(texture);

            expect(warn).toHaveBeenCalledWith(expect.stringContaining("relying on legacy framebuffer resolve"), 1);
        });

        it.each([1, 2])("keeps legacy frame graph mip resolves when explicit generation is unavailable (%s colors)", (textureCount) => {
            vi.stubGlobal("_native", { Engine: new Proxy({}, { get: (_target, name) => (name === "COMMAND_GENERATEMIPMAPS" ? undefined : String(name)) }) });
            const { engine, nativeEngine, bound } = createEngine();
            const target = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount, dontCreateTextures: true, generateDepthBuffer: false }
            ) as NativeRenderTargetWrapper;
            for (let i = 0; i < textureCount; i++) {
                target.setTexture(engine._createInternalTexture({ width: 64, height: 64 }, { createMipMaps: i === 0, generateMipMaps: false }), i, false);
            }

            engine.bindFramebuffer(target);

            expect(textureCount === 1 ? [nativeEngine.createFrameBuffer.mock.lastCall![8]] : nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual(
                Array.from({ length: textureCount }, (_value, index) => index === 0)
            );
            expect(target.textures!.every((texture) => !texture.generateMipMaps)).toBe(true);
            const first = bound();
            engine.bindFramebuffer(target);
            expect(bound()).toBe(first);
        });

        it("rejects explicit generation without allocated mip storage", () => {
            const { engine } = createEngine();
            const texture = engine._createInternalTexture({ width: 64, height: 64 }, {});
            expect(() => engine.generateMipmaps(texture)).toThrow("with mip storage");
        });

        it.each([Constants.TEXTURE_2D, Constants.TEXTURE_2D_ARRAY, Constants.TEXTURE_CUBE_MAP])(
            "preserves authored color mips when adding sampleable depth to target type %s",
            (targetType) => {
                const { engine, nativeEngine } = createEngine();
                const options = { createMipMaps: true, generateMipMaps: false, generateDepthBuffer: false };
                const target =
                    targetType === Constants.TEXTURE_CUBE_MAP
                        ? engine.createRenderTargetCubeTexture(64, options)
                        : engine.createRenderTargetTexture({ width: 64, height: 64, layers: targetType === Constants.TEXTURE_2D_ARRAY ? 3 : 0 }, options);

                target.createDepthStencilTexture();

                expect(nativeEngine.createMultiFrameBuffer).toHaveBeenCalled();
                for (const call of nativeEngine.createMultiFrameBuffer.mock.calls) {
                    expect(call[8]).toEqual([false]);
                }
            }
        );

        it("recreates a layered MRT when an attachment's mip generation policy changes", () => {
            const { engine, nativeEngine, bound } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                {
                    textureCount: 2,
                    createMipMaps: true,
                    generateMipMaps: false,
                    targetTypes: [Constants.TEXTURE_CUBE_MAP, Constants.TEXTURE_2D_ARRAY],
                    layerCounts: [0, 3],
                    faceIndex: [2, 0],
                    layerIndex: [0, 1],
                }
            ) as NativeRenderTargetWrapper;

            engine.bindFramebuffer(rtWrapper);
            const first = bound();
            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([false, false]);
            rtWrapper.textures![1].generateMipMaps = true;

            engine.bindFramebuffer(rtWrapper);

            expect(bound()).not.toBe(first);
            expect(bound().layers).toEqual([2, 1]);
            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([false, true]);
            engine.bindFramebuffer(rtWrapper);
            expect(nativeEngine.createMultiFrameBuffer).toHaveBeenCalledTimes(2);
        });

        it("keeps a depth buffer for an MRT that requests a depth texture", () => {
            const { engine } = createEngine();
            vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 2, generateDepthBuffer: false, generateDepthTexture: true }
            ) as NativeRenderTargetWrapper;

            const framebuffer = rtWrapper._framebuffer as unknown as FakeFramebuffer;
            expect(framebuffer.colors).toEqual(rtWrapper.textures!.map(resourceOf));
            expect(framebuffer.depth).toBe(true);
        });

        it("only allocates mips for multisampled render targets when the runtime supports it", () => {
            for (const supported of [false, true]) {
                const { engine, nativeEngine } = createEngine({ multisampledMipmaps: supported });
                engine._createInternalTexture({ width: 64, height: 64 }, { generateMipMaps: true, samples: 4 });
                expect(nativeEngine.initializeTexture.mock.lastCall![3]).toBe(supported);
            }
        });

        // Mesh blending tags its geometry with an 8-bit unsigned integer attachment.
        it("allocates a RED_INTEGER unsigned byte render target as R8U", () => {
            const { engine, nativeEngine } = createEngine();
            engine._createInternalTexture({ width: 64, height: 64 }, { format: Constants.TEXTUREFORMAT_RED_INTEGER, type: Constants.TEXTURETYPE_UNSIGNED_BYTE });
            expect(nativeEngine.initializeTexture.mock.lastCall![4]).toBe("TEXTURE_FORMAT_R8U");
        });

        it("rebuilds the shared frame graph framebuffer when a non-primary attachment changes", () => {
            const { engine, bound } = createEngine();
            const primary = engine._createInternalTexture({ width: 64, height: 64 }, {});
            const secondaryA = engine._createInternalTexture({ width: 64, height: 64 }, {});
            const secondaryB = engine._createInternalTexture({ width: 64, height: 64 }, {});
            const createFrameGraphTarget = (secondary: InternalTexture) => {
                const rtWrapper = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 2, dontCreateTextures: true }) as NativeRenderTargetWrapper;
                rtWrapper.setTexture(primary, 0, false);
                rtWrapper.setTexture(secondary, 1, false);
                return rtWrapper;
            };

            const retained = createFrameGraphTarget(secondaryA);
            engine.bindFramebuffer(retained);
            const first = bound();
            const changed = createFrameGraphTarget(secondaryA);
            engine.bindFramebuffer(changed);
            expect(bound()).toBe(first);
            changed.setTexture(secondaryB, 1, false);
            engine.bindFramebuffer(changed);

            expect(bound()).not.toBe(first);
            expect(bound().colors).toEqual([resourceOf(primary), resourceOf(secondaryB)]);
            engine.bindFramebuffer(retained);
            expect(bound()).toBe(first);
            expect(bound().colors).toEqual([resourceOf(primary), resourceOf(secondaryA)]);
        });

        it("rebuilds a flat frame graph framebuffer when its depth attachment changes", () => {
            const { engine, bound } = createEngine();
            const color = engine._createInternalTexture({ width: 64, height: 64 }, {});
            const depth1 = engine._createInternalTexture({ width: 64, height: 64 }, {});
            const depth2 = engine._createInternalTexture({ width: 64, height: 64 }, {});
            const rtWrapper = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 1, dontCreateTextures: true }) as NativeRenderTargetWrapper;
            rtWrapper.setTexture(color, 0, false);
            rtWrapper.setDepthStencilTexture(depth1, false);

            engine.bindFramebuffer(rtWrapper);
            const first = bound();
            expect(first.explicitDepth).toBe(resourceOf(depth1));

            rtWrapper.setDepthStencilTexture(depth2);
            engine.bindFramebuffer(rtWrapper);

            expect(bound()).not.toBe(first);
            expect(bound().explicitDepth).toBe(resourceOf(depth2));
        });

        it("keeps every flat MRT color attachment when adding a depth texture", () => {
            const { engine, bound } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 2, generateDepthBuffer: false }) as NativeRenderTargetWrapper;

            rtWrapper.createDepthStencilTexture(0, false, false, 1);
            engine.bindFramebuffer(rtWrapper);

            expect(bound().colors).toEqual(rtWrapper.textures!.map(resourceOf));
            expect(bound().explicitDepth).toBe(resourceOf(rtWrapper._depthStencilTexture!));
        });

        it("rebuilds a depth-attached flat MRT when a color attachment changes", () => {
            const { engine, bound } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 2, generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            const firstColor = rtWrapper.textures![0];
            const replacement = engine._createInternalTexture({ width: 64, height: 64 }, {});
            rtWrapper.createDepthStencilTexture(0, false, false, 1);
            const depth = rtWrapper._depthStencilTexture!;

            engine.bindFramebuffer(rtWrapper);
            const firstFramebuffer = bound();
            rtWrapper.setTexture(replacement, 1);
            engine.bindFramebuffer(rtWrapper);

            expect(bound()).not.toBe(firstFramebuffer);
            expect(bound().colors).toEqual([resourceOf(firstColor), resourceOf(replacement)]);
            expect(bound().explicitDepth).toBe(resourceOf(depth));
        });

        it("invalidates cached volume framebuffers when the color texture changes", () => {
            const { engine, released, bound } = createEngine();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 4 }, {}) as NativeRenderTargetWrapper;
            const replacement = engine._createInternalTexture({ width: 64, height: 64, depth: 4 }, {});

            engine.bindFramebuffer(rtWrapper, undefined, 32, 32, true, 1, 2);
            const first = bound();
            rtWrapper.setTexture(replacement, 0, false);
            engine.bindFramebuffer(rtWrapper, undefined, 32, 32, true, 1, 2);

            expect(released).toContain(first);
            expect(bound()).not.toBe(first);
            expect(bound().colors).toEqual([resourceOf(replacement)]);
        });

        it("binds explicit depth to volume slices and rebuilds it for sample changes", () => {
            const { engine, released, bound } = createEngine();
            const depthTarget = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            const depth = depthTarget.createDepthStencilTexture();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 4 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            rtWrapper.setDepthStencilTexture(depth, false);

            engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, true, 0, 2);
            const first = bound();
            expect(first.multi).toBe(true);
            expect(first.colors).toEqual([resourceOf(rtWrapper.texture!)]);
            expect(first.layers).toEqual([2]);
            expect(first.explicitDepth).toBe(resourceOf(depth));

            engine.updateRenderTargetTextureSampleCount(rtWrapper, 4);
            engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, true, 0, 2);

            expect(released).toContain(first);
            expect(bound()).not.toBe(first);
            expect(bound().samples).toBe(4);
            expect(bound().explicitDepth).toBe(resourceOf(depth));
            expect(depth.samples).toBe(4);
            expect(() => engine.bindFramebuffer(rtWrapper, undefined, 32, 32, true, 1, 2)).toThrow("only support rendering to mip 0");

            const { engine: legacyEngine } = createEngine({ multiFrameBuffer: false });
            const legacyVolume = legacyEngine.createRenderTargetTexture({ width: 64, height: 64, depth: 4 }, {}) as NativeRenderTargetWrapper;
            const unsupportedDepth = legacyEngine._createInternalTexture({ width: 64, height: 64 }, {});
            unsupportedDepth.samples = 1;
            expect(() => legacyVolume.setDepthStencilTexture(unsupportedDepth, false)).toThrow("require createMultiFrameBuffer support");
            expect(legacyVolume._depthStencilTexture).toBeNull();
        });

        it.each([false, true])("preserves volume mip generation policy (%s) with and without explicit depth after sample changes", (generateMipMaps) => {
            const { engine, nativeEngine } = createEngine({ multisampledMipmaps: true });
            const target = engine.createRenderTargetTexture(
                { width: 64, height: 64, depth: 4 },
                { createMipMaps: true, generateMipMaps, generateDepthBuffer: false }
            ) as NativeRenderTargetWrapper;
            engine.bindFramebuffer(target, undefined, undefined, undefined, true, 0, 2);
            expect(nativeEngine.createFrameBuffer.mock.lastCall![8]).toBe(generateMipMaps);

            target.createDepthStencilTexture();
            engine.bindFramebuffer(target, undefined, undefined, undefined, true, 0, 2);
            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([generateMipMaps]);

            engine.updateRenderTargetTextureSampleCount(target, 4);
            engine.bindFramebuffer(target, undefined, undefined, undefined, true, 0, 2);
            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([generateMipMaps]);
        });

        it("invalidates cached volume slices when depth is created or recreated on the volume", () => {
            const { engine, released, bound } = createEngine();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 4 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;

            // Cache a slice framebuffer and a nonzero-mip framebuffer before any depth exists.
            engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, true, 0, 1);
            const noDepth = bound();
            expect(noDepth.explicitDepth).toBeUndefined();
            engine.bindFramebuffer(rtWrapper, undefined, 32, 32, true, 1, 1);
            const noDepthMip = bound();

            const depth = rtWrapper.createDepthStencilTexture();
            expect(released).toContain(noDepth);
            expect(released).toContain(noDepthMip);
            engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, true, 0, 1);
            const withDepth = bound();
            expect(withDepth).not.toBe(noDepth);
            expect(withDepth.multi).toBe(true);
            expect(withDepth.layers).toEqual([1]);
            expect(withDepth.explicitDepth).toBe(resourceOf(depth));
            // A depth texture created on the volume has no native handle yet, so the first slice must request depth
            // for the native side to allocate and alias it.
            expect(withDepth.depth).toBe(true);
            expect(withDepth.stencil).toBe(false);
            // The previously cached nonzero mip must not bypass the explicit-depth mip rejection.
            expect(() => engine.bindFramebuffer(rtWrapper, undefined, 32, 32, true, 1, 1)).toThrow("only support rendering to mip 0");

            const recreated = rtWrapper.createDepthStencilTexture(0, true, true);
            expect(recreated).not.toBe(depth);
            expect(released).toContain(withDepth);
            engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, true, 0, 1);
            expect(bound()).not.toBe(withDepth);
            expect(bound().explicitDepth).toBe(resourceOf(recreated));
            expect(bound().stencil).toBe(true);
        });

        it("rebuilds a layered MRT when its faces, attachments or explicit depth change", () => {
            const { engine, bound } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 2, targetTypes: [Constants.TEXTURE_CUBE_MAP, Constants.TEXTURE_2D], faceIndex: [0, 0], layerIndex: [0, 0] }
            ) as NativeRenderTargetWrapper;

            engine.bindFramebuffer(rtWrapper);
            const first = bound();
            expect(first.layers).toEqual([0, 0]);
            engine.bindFramebuffer(rtWrapper);
            expect(bound()).toBe(first);

            rtWrapper.setLayerAndFaceIndex(0, 0, 3);
            engine.bindFramebuffer(rtWrapper);
            expect(bound().layers).toEqual([3, 0]);

            const replacement = engine._createInternalTexture({ width: 64, height: 64 }, {});
            rtWrapper.setTexture(replacement, 1, false);
            engine.bindFramebuffer(rtWrapper);
            expect(bound().colors).toEqual([resourceOf(rtWrapper.textures![0]), resourceOf(replacement)]);
            expect(bound().layers).toEqual([3, 0]);

            const depthTexture = engine._createInternalTexture({ width: 64, height: 64 }, {});
            rtWrapper._depthStencilTexture = depthTexture;
            engine.bindFramebuffer(rtWrapper);
            expect(bound().explicitDepth).toBe(resourceOf(depthTexture));
            expect(bound().depth).toBe(true);
        });

        it("allocates volume storage for TEXTURE_3D MRT attachments and renders the selected slice", () => {
            const { engine, nativeEngine, bound } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 1, targetTypes: [Constants.TEXTURE_3D], layerCounts: [4] }
            ) as NativeRenderTargetWrapper;

            const texture = rtWrapper.textures![0];
            expect(texture.is3D).toBe(true);
            expect(texture.depth).toBe(4);
            expect(nativeEngine.initializeTexture.mock.lastCall!.slice(9)).toEqual([4, true]);

            rtWrapper.setLayerAndFaceIndex(0, 2);
            engine.bindFramebuffer(rtWrapper);
            expect(bound().colors).toEqual([resourceOf(texture)]);
            expect(bound().layers).toEqual([2]);
        });

        it("defers voxelization slab attachments to the shared voxel grid without allocating placeholders", () => {
            const { engine, nativeEngine, bound } = createEngine();
            const resolution = 16;
            const drawBuffers = 4;
            const numSlabs = resolution / drawBuffers;
            const voxelGrid = engine.createRenderTargetTexture(
                { width: resolution, height: resolution, depth: resolution },
                { generateMipMaps: false, generateDepthBuffer: false, type: Constants.TEXTURETYPE_UNSIGNED_BYTE, format: Constants.TEXTUREFORMAT_R }
            ).texture!;
            nativeEngine.initializeTexture.mockClear();

            const slabs = Array.from({ length: numSlabs }, (_, slab) => {
                const rtWrapper = engine.createMultipleRenderTarget(
                    { width: resolution, height: resolution, depth: resolution },
                    { textureCount: drawBuffers, ..._IblShadowsVoxelRenderer._CreateVoxelSlabMRTOptions(drawBuffers, resolution, slab) },
                    true
                ) as NativeRenderTargetWrapper;
                for (let i = 0; i < drawBuffers; i++) {
                    rtWrapper.setTexture(voxelGrid, i, false);
                }
                return rtWrapper;
            });
            expect(nativeEngine.initializeTexture).not.toHaveBeenCalled();

            slabs.forEach((rtWrapper, slab) => {
                engine.bindFramebuffer(rtWrapper);
                expect(bound().colors).toEqual(new Array(drawBuffers).fill(resourceOf(voxelGrid)));
                expect(bound().layers).toEqual(Array.from({ length: drawBuffers }, (_, i) => slab * drawBuffers + i));
            });
            expect(nativeEngine.initializeTexture).not.toHaveBeenCalled();
        });

        it("keeps cube and array MRT attachments layered when the sample count changes", () => {
            const { engine, nativeEngine, bound } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 2, targetTypes: [Constants.TEXTURE_CUBE_MAP, Constants.TEXTURE_2D_ARRAY], layerCounts: [0, 3], faceIndex: [2, 0], layerIndex: [0, 1] }
            ) as NativeRenderTargetWrapper;
            engine.bindFramebuffer(rtWrapper);
            nativeEngine.initializeTexture.mockClear();

            engine.updateMultipleRenderTargetTextureSampleCount(rtWrapper, 4);

            expect(nativeEngine.initializeTexture.mock.calls.map((call: unknown[]) => call.slice(7))).toEqual([
                [4, true, 0, false],
                [4, false, 3, false],
            ]);
            engine.bindFramebuffer(rtWrapper);
            expect(bound().layers).toEqual([2, 1]);
            expect(bound().samples).toBe(4);
        });

        it("reattaches a recreated sampleable depth array when a layered render target changes samples", () => {
            const { engine, created, releasedTextures } = createEngine();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64, layers: 3 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            rtWrapper.createDepthStencilTexture(0, false, false, 1);
            const depthTexture = rtWrapper._depthStencilTexture!;
            const previousDepth = resourceOf(depthTexture);
            created.length = 0;

            engine.updateRenderTargetTextureSampleCount(rtWrapper, 4);

            const newDepth = resourceOf(depthTexture);
            expect(newDepth).not.toBe(previousDepth);
            expect(releasedTextures).toContain(previousDepth);
            expect(depthTexture.samples).toBe(4);
            const framebuffers = rtWrapper._framebuffers as unknown as FakeFramebuffer[];
            expect(framebuffers.map((framebuffer) => [framebuffer.layers, framebuffer.explicitDepth, framebuffer.samples])).toEqual(
                [0, 1, 2].map((layer) => [[layer], newDepth, 4])
            );
        });

        it("preserves 2D-array layers across render target rebuilding", () => {
            const { engine, nativeEngine, bound } = createEngine();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64, layers: 3 }, {}) as NativeRenderTargetWrapper;
            const texture = rtWrapper.texture!;
            nativeEngine.initializeTexture.mockClear();

            (rtWrapper as any)._rebuild();
            engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, undefined, undefined, 2);

            expect(rtWrapper.texture).toBe(texture);
            expect(rtWrapper.layers).toBe(3);
            expect(rtWrapper.depth).toBe(0);
            expect(nativeEngine.initializeTexture.mock.lastCall!.slice(8)).toEqual([false, 3, false]);
            expect(bound().layers).toEqual([2]);
        });

        it("keeps every 2D-array framebuffer after removing its depth texture", () => {
            const { engine, bound } = createEngine();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64, layers: 3 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            rtWrapper.createDepthStencilTexture(0, false, false, 1);

            rtWrapper.setDepthStencilTexture(null);
            engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, undefined, undefined, 2);

            expect(rtWrapper._framebuffers).toHaveLength(3);
            expect(bound().layers).toEqual([2]);
            expect(bound().explicitDepth).toBeUndefined();
        });

        it("recreates an owned MRT depth texture when its sample count changes", () => {
            const { engine, bound, releasedTextures } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 2, generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            rtWrapper.createDepthStencilTexture(0, false, false, 1);
            const depth = rtWrapper._depthStencilTexture!;
            const previousDepth = resourceOf(depth);

            engine.updateMultipleRenderTargetTextureSampleCount(rtWrapper, 4);
            engine.bindFramebuffer(rtWrapper);

            expect(depth.samples).toBe(4);
            expect(resourceOf(depth)).not.toBe(previousDepth);
            expect(releasedTextures).toContain(previousDepth);
            expect(bound().samples).toBe(4);
            expect(bound().explicitDepth).toBe(resourceOf(depth));
        });

        it("rejects changing MRT samples while its depth texture is shared", () => {
            const { engine } = createEngine();
            const source = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 1 }) as NativeRenderTargetWrapper;
            const destination = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 1 }) as NativeRenderTargetWrapper;
            source.createDepthStencilTexture(0, false, false, 1);
            source.shareDepth(destination);

            expect(() => engine.updateMultipleRenderTargetTextureSampleCount(destination, 4)).toThrow("cannot change samples while using a shared depth texture");
            expect(destination.samples).toBe(1);
            expect(destination.textures![0].samples).toBe(1);
        });

        it("rejects changing single-target samples while its depth texture is shared", () => {
            const { engine, nativeEngine } = createEngine();
            const source = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            source.createDepthStencilTexture(0, false, false, 1);
            source.shareDepth(destination);
            const colorResource = resourceOf(destination.texture!);
            const depthResource = resourceOf(source._depthStencilTexture!);
            nativeEngine.initializeTexture.mockClear();

            expect(() => engine.updateRenderTargetTextureSampleCount(destination, 4)).toThrow(
                "updateRenderTargetTextureSampleCount: cannot change samples while using a shared depth texture."
            );
            expect(destination.samples).toBe(1);
            expect(destination.texture!.samples).toBe(1);
            expect(resourceOf(destination.texture!)).toBe(colorResource);
            expect(resourceOf(source._depthStencilTexture!)).toBe(depthResource);
            expect(nativeEngine.initializeTexture).not.toHaveBeenCalled();
        });

        it("rejects explicit depth with a mismatched sample count before mutating the target", () => {
            for (const multi of [false, true]) {
                const { engine, created, released } = createEngine();
                const create = (samples: number) =>
                    (multi
                        ? engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 2, generateDepthBuffer: false, samples })
                        : engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false, samples })) as NativeRenderTargetWrapper;
                const source = create(1);
                const destination = create(4);
                const sourceDepth = source.createDepthStencilTexture(0, false, false, 1);
                const destinationDepth = destination.createDepthStencilTexture(0, false, false, 4);
                const framebuffer = destination._framebufferDepthStencil ?? destination._framebuffer;
                const references = [sourceDepth._references, destinationDepth._references];
                const createdCount = created.length;
                const releasedCount = released.length;

                expect(() => source.shareDepth(destination)).toThrow("must use the render target's sample count");
                expect(() => destination.setDepthStencilTexture(sourceDepth, false)).toThrow("must use the render target's sample count");
                expect(() => destination.createDepthStencilTexture(0, false, false, 1)).toThrow("must use the render target's sample count");

                expect(destination._depthStencilTexture).toBe(destinationDepth);
                expect([sourceDepth._references, destinationDepth._references]).toEqual(references);
                expect(destination._framebufferDepthStencil ?? destination._framebuffer).toBe(framebuffer);
                expect(created).toHaveLength(createdCount);
                expect(released).toHaveLength(releasedCount);
            }
        });

        it("keeps the explicit depth stencil aspect when recreating flat and layered MRT depth", () => {
            for (const layered of [false, true]) {
                const { engine, bound } = createEngine();
                const rtWrapper = engine.createMultipleRenderTarget(
                    { width: 64, height: 64 },
                    layered
                        ? { textureCount: 1, targetTypes: [Constants.TEXTURE_2D_ARRAY], layerCounts: [3], generateStencilBuffer: false }
                        : { textureCount: 1, generateDepthBuffer: false, generateStencilBuffer: false }
                ) as NativeRenderTargetWrapper;
                const depth = rtWrapper.createDepthStencilTexture(0, false, true, 1);
                expect(depth.format).toBe(Constants.TEXTUREFORMAT_DEPTH24_STENCIL8);
                const previousDepth = resourceOf(depth);

                engine.updateMultipleRenderTargetTextureSampleCount(rtWrapper, 4);
                engine.bindFramebuffer(rtWrapper);

                expect(resourceOf(depth)).not.toBe(previousDepth);
                expect(bound().explicitDepth).toBe(resourceOf(depth));
                expect(bound().stencil).toBe(true);
            }
        });

        it("rejects nonzero cube mips while an explicit depth texture is attached", () => {
            for (const attach of ["create", "share"] as const) {
                const { engine, nativeEngine, bound } = createEngine();
                const rtWrapper = engine.createRenderTargetCubeTexture(64, { generateMipMaps: true, generateDepthBuffer: false }) as NativeRenderTargetWrapper;
                let depth: InternalTexture;
                if (attach === "create") {
                    depth = rtWrapper.createDepthStencilTexture(0, false, false, 1);
                } else {
                    const source = engine.createRenderTargetCubeTexture(64, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
                    depth = source.createDepthStencilTexture(0, false, false, 1);
                    source.shareDepth(rtWrapper);
                }

                engine.bindFramebuffer(rtWrapper, 0);
                expect(bound().explicitDepth).toBe(resourceOf(depth));
                nativeEngine.createFrameBuffer.mockClear();
                nativeEngine.createMultiFrameBuffer.mockClear();

                expect(() => engine.bindFramebuffer(rtWrapper, 0, undefined, undefined, undefined, 1)).toThrow("only support rendering to mip 0");
                expect(rtWrapper._layerFramebuffers?.size ?? 0).toBe(0);
                expect(nativeEngine.createFrameBuffer).not.toHaveBeenCalled();
                expect(nativeEngine.createMultiFrameBuffer).not.toHaveBeenCalled();
            }
        });

        it("reattaches shared depth to an ordinary render target", () => {
            const { engine, bound } = createEngine();
            const source = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            source.createDepthStencilTexture(0, false, false, 1);
            destination.createDepthStencilTexture(0, false, false, 1);
            const sharedDepth = source._depthStencilTexture!;

            source.shareDepth(destination);
            engine.bindFramebuffer(destination);

            expect(destination._depthStencilTexture).toBe(sharedDepth);
            expect(bound().colors).toEqual([resourceOf(destination.texture!)]);
            expect(bound().explicitDepth).toBe(resourceOf(sharedDepth));
        });

        it.each([false, true])("shares an auto-generated depth buffer with its contents when the runtime supports it (stencil: %s)", (generateStencilBuffer) => {
            const { engine, bound, created, released, nativeEngine } = createEngine({ shareGeneratedDepth: true });
            const source = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateStencilBuffer }) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            const sourceFramebuffer = source._framebuffer;
            engine.bindFramebuffer(source);
            engine.unBindFramebuffer(source);
            const createdCount = created.length;

            source.shareDepth(destination);

            const sharedDepth = source._depthStencilTexture!;
            expect(nativeEngine.shareFrameBufferDepthStencil).toHaveBeenCalledWith(sourceFramebuffer, resourceOf(sharedDepth));
            expect(sharedDepth.format).toBe(generateStencilBuffer ? Constants.TEXTUREFORMAT_DEPTH24_STENCIL8 : Constants.TEXTUREFORMAT_DEPTH32_FLOAT);
            expect(source._depthStencilTextureWithStencil).toBe(generateStencilBuffer);
            expect(destination._depthStencilTexture).toBe(sharedDepth);
            // The source keeps its framebuffer (and the depth contents rendered into it); only the destination is rebuilt.
            expect(source._framebuffer).toBe(sourceFramebuffer);
            expect(released).not.toContain(sourceFramebuffer);
            expect(created.slice(createdCount).every((framebuffer) => framebuffer.explicitDepth === resourceOf(sharedDepth))).toBe(true);
            engine.bindFramebuffer(destination);
            expect(bound().explicitDepth).toBe(resourceOf(sharedDepth));
        });

        it.each([
            ["cube", (engine: ThinNativeEngine) => engine.createRenderTargetCubeTexture(64, {})],
            ["2D array", (engine: ThinNativeEngine) => engine.createRenderTargetTexture({ width: 64, height: 64, layers: 3 }, {})],
            ["3D", (engine: ThinNativeEngine) => engine.createRenderTargetTexture({ width: 64, height: 64, depth: 3 }, {})],
            [
                "layered MRT",
                (engine: ThinNativeEngine) =>
                    engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 1, targetTypes: [Constants.TEXTURE_2D_ARRAY], layerCounts: [3], layerIndex: [1] }),
            ],
        ])("shares one generated depth allocation across a %s target", (_name, createSource) => {
            const { engine, bound, nativeEngine } = createEngine({ shareGeneratedDepth: true });
            const source = createSource(engine) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            if (source.is3D) {
                engine.bindFramebuffer(source, undefined, undefined, undefined, undefined, 0, 0);
            } else if (source._usesLayeredFramebuffer) {
                engine.bindFramebuffer(source);
            }
            const sourceFramebuffer = source._framebuffer ?? source._layerFramebuffers?.values().next().value;

            source.shareDepth(destination);

            const sharedDepth = source._depthStencilTexture!;
            expect(sourceFramebuffer).toBeTruthy();
            expect(nativeEngine.shareFrameBufferDepthStencil).toHaveBeenCalledWith(sourceFramebuffer, resourceOf(sharedDepth));
            expect(destination._depthStencilTexture).toBe(sharedDepth);
            engine.bindFramebuffer(destination);
            expect(bound().explicitDepth).toBe(resourceOf(sharedDepth));
        });

        it.each([
            ["3D", (engine: ThinNativeEngine) => engine.createRenderTargetTexture({ width: 64, height: 64, depth: 3 }, {})],
            [
                "layered MRT",
                (engine: ThinNativeEngine) =>
                    engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 1, targetTypes: [Constants.TEXTURE_2D_ARRAY], layerCounts: [3], layerIndex: [1] }),
            ],
        ])("applies a generated depth share after a lazy %s framebuffer is first bound", (_name, createSource) => {
            const { engine, bound, nativeEngine } = createEngine({ shareGeneratedDepth: true });
            const warn = vi.spyOn(Logger, "Warn");
            const source = createSource(engine) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;

            source.shareDepth(destination);

            expect(nativeEngine.shareFrameBufferDepthStencil).not.toHaveBeenCalled();
            expect(destination._depthStencilTexture).toBeNull();

            if (source.is3D) {
                engine.bindFramebuffer(source, undefined, undefined, undefined, undefined, 0, 0);
            } else {
                engine.bindFramebuffer(source);
            }

            const sharedDepth = source._depthStencilTexture!;
            expect(nativeEngine.shareFrameBufferDepthStencil).toHaveBeenCalledTimes(1);
            expect(destination._depthStencilTexture).toBe(sharedDepth);
            expect(warn).not.toHaveBeenCalled();
            engine.bindFramebuffer(destination);
            expect(bound().explicitDepth).toBe(resourceOf(sharedDepth));
        });

        it.each([
            ["3D", (engine: ThinNativeEngine) => engine.createRenderTargetTexture({ width: 64, height: 64, depth: 3 }, {})],
            [
                "layered MRT",
                (engine: ThinNativeEngine) =>
                    engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 1, targetTypes: [Constants.TEXTURE_2D_ARRAY], layerCounts: [3], layerIndex: [1] }),
            ],
            [
                "flat frame graph MRT",
                (engine: ThinNativeEngine) => {
                    const source = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 1, dontCreateTextures: true }) as NativeRenderTargetWrapper;
                    source.setTexture(engine._createInternalTexture({ width: 64, height: 64 }, {}), 0, false);
                    return source;
                },
            ],
        ])("applies a generated depth share when the destination binds before its lazy %s source", (_name, createSource) => {
            const { engine, bound, nativeEngine } = createEngine({ shareGeneratedDepth: true });
            const source = createSource(engine) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;

            source.shareDepth(destination);
            engine.bindFramebuffer(destination);

            const sharedDepth = source._depthStencilTexture!;
            expect(nativeEngine.shareFrameBufferDepthStencil).toHaveBeenCalledTimes(1);
            expect(destination._depthStencilTexture).toBe(sharedDepth);
            expect(bound().colors).toEqual([resourceOf(destination.texture!)]);
            expect(bound().explicitDepth).toBe(resourceOf(sharedDepth));

            if (source.is3D) {
                engine.bindFramebuffer(source, undefined, undefined, undefined, undefined, 0, 0);
            } else {
                engine.bindFramebuffer(source);
            }
            expect(nativeEngine.shareFrameBufferDepthStencil).toHaveBeenCalledTimes(1);
            expect(destination._depthStencilTexture).toBe(sharedDepth);
        });

        it("cancels a deferred generated depth share when the destination is disposed", () => {
            const { engine, nativeEngine } = createEngine({ shareGeneratedDepth: true });
            const source = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 3 }, {}) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;

            source.shareDepth(destination);
            destination.dispose();
            engine.bindFramebuffer(source, undefined, undefined, undefined, undefined, 0, 0);

            expect(nativeEngine.shareFrameBufferDepthStencil).not.toHaveBeenCalled();
            expect(source._depthStencilTexture).toBeNull();
            expect(destination._depthStencilTexture).toBeNull();
            expect(destination._framebuffer).toBeNull();
            expect(destination._framebufferDepthStencil).toBeNull();
        });

        it("cancels a deferred generated depth share when the destination creates explicit depth", () => {
            const { engine, nativeEngine } = createEngine({ shareGeneratedDepth: true });
            const source = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 3 }, {}) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;

            source.shareDepth(destination);
            const explicitDepth = destination.createDepthStencilTexture(0, false, false, 1);
            engine.bindFramebuffer(source, undefined, undefined, undefined, undefined, 0, 0);

            expect(nativeEngine.shareFrameBufferDepthStencil).not.toHaveBeenCalled();
            expect(source._depthStencilTexture).toBeNull();
            expect(destination._depthStencilTexture).toBe(explicitDepth);
        });

        it("retries failed and unprocessed deferred generated depth shares", () => {
            const { engine, nativeEngine } = createEngine({ shareGeneratedDepth: true });
            const source = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 3 }, { samples: 1 }) as NativeRenderTargetWrapper;
            const correctedDestination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false, samples: 1 }) as NativeRenderTargetWrapper;
            const compatibleDestination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false, samples: 1 }) as NativeRenderTargetWrapper;

            source.shareDepth(correctedDestination);
            source.shareDepth(compatibleDestination);
            engine.updateRenderTargetTextureSampleCount(correctedDestination, 4);

            expect(() => engine.bindFramebuffer(source, undefined, undefined, undefined, undefined, 0, 0)).toThrow("must use the render target's sample count");
            expect(nativeEngine.shareFrameBufferDepthStencil).not.toHaveBeenCalled();
            expect(correctedDestination._depthStencilTexture).toBeNull();
            expect(compatibleDestination._depthStencilTexture).toBeNull();

            engine.updateRenderTargetTextureSampleCount(correctedDestination, 1);
            engine.bindFramebuffer(source, undefined, undefined, undefined, undefined, 0, 0);

            const sharedDepth = source._depthStencilTexture!;
            expect(nativeEngine.shareFrameBufferDepthStencil).toHaveBeenCalledTimes(1);
            expect(correctedDestination._depthStencilTexture).toBe(sharedDepth);
            expect(compatibleDestination._depthStencilTexture).toBe(sharedDepth);
        });

        it("does not validate generated depth samples when the runtime lacks sharing support", () => {
            const previousWarningState = (NativeRenderTargetWrapper as any)._HasWarnedAboutGeneratedDepthSharing;
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const { engine } = createEngine();
            const source = engine.createRenderTargetTexture({ width: 64, height: 64 }, { samples: 1 }) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false, samples: 4 }) as NativeRenderTargetWrapper;

            try {
                expect(() => source.shareDepth(destination)).not.toThrow();
                expect(source._depthStencilTexture).toBeNull();
                expect(destination._depthStencilTexture).toBeNull();
                expect(warn).toHaveBeenCalledWith(expect.stringContaining("Continuing with separate depth buffers"));
            } finally {
                (NativeRenderTargetWrapper as any)._HasWarnedAboutGeneratedDepthSharing = previousWarningState;
                warn.mockRestore();
            }
        });

        it("keeps separate generated depth buffers and warns once when sharing is unsupported", () => {
            const warn = vi.spyOn(Logger, "Warn");

            for (const apiPresent of [false, true]) {
                const { engine, nativeEngine, created, released } = createEngine({ shareGeneratedDepth: apiPresent });
                if (apiPresent) {
                    nativeEngine.shareFrameBufferDepthStencil.mockReturnValue(false);
                }
                const source = engine.createRenderTargetTexture({ width: 64, height: 64 }, {}) as NativeRenderTargetWrapper;
                const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, {}) as NativeRenderTargetWrapper;
                const sourceFramebuffer = source._framebuffer;
                const destinationFramebuffer = destination._framebuffer;
                const createdCount = created.length;
                const releasedCount = released.length;

                expect(() => source.shareDepth(destination)).not.toThrow();
                source.shareDepth(destination);

                expect(source._depthStencilTexture).toBeNull();
                expect(destination._depthStencilTexture).toBeNull();
                expect(source._framebuffer).toBe(sourceFramebuffer);
                expect(destination._framebuffer).toBe(destinationFramebuffer);
                expect(created).toHaveLength(createdCount);
                expect(released).toHaveLength(releasedCount);
            }

            expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Continuing with separate depth buffers"));
            warn.mockRestore();
        });

        it("restores generated depth sharing after native resources are rebuilt without requiring a generated-depth framebuffer", () => {
            const { engine, nativeEngine, bound } = createEngine({ shareGeneratedDepth: true });
            const source = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 3 }, {}) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 3 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            engine.bindFramebuffer(source, undefined, undefined, undefined, undefined, 0, 0);
            source.shareDepth(destination);
            const previousDepth = resourceOf(source._depthStencilTexture!);

            rebuildGraphicsResources(engine);

            const sharedDepth = source._depthStencilTexture!;
            expect(resourceOf(sharedDepth)).not.toBe(previousDepth);
            expect(destination._depthStencilTexture).toBe(sharedDepth);
            expect(nativeEngine.shareFrameBufferDepthStencil).toHaveBeenCalledTimes(1);
            engine.bindFramebuffer(destination, undefined, undefined, undefined, undefined, undefined, 2);
            expect(bound().explicitDepth).toBe(resourceOf(sharedDepth));
        });

        it("restores a 2D array generated depth share as one depth layer", () => {
            const { engine, bound } = createEngine({ shareGeneratedDepth: true });
            const source = engine.createRenderTargetTexture({ width: 64, height: 64, layers: 3 }, {}) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            source.shareDepth(destination);

            rebuildGraphicsResources(engine);

            const sharedDepth = source._depthStencilTexture!;
            expect(sharedDepth.is2DArray).toBe(false);
            expect(sharedDepth.depth).toBe(0);
            expect(destination._depthStencilTexture).toBe(sharedDepth);

            engine.bindFramebuffer(source, undefined, undefined, undefined, undefined, undefined, 2);
            expect(bound().explicitDepth).toBe(resourceOf(sharedDepth));
            engine.bindFramebuffer(destination);
            expect(bound().explicitDepth).toBe(resourceOf(sharedDepth));
        });

        it("restores generated depth sharing through a surviving destination after the original source is disposed", () => {
            const { engine, bound } = createEngine({ shareGeneratedDepth: true });
            const source = engine.createRenderTargetTexture({ width: 64, height: 64 }, {}) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            source.shareDepth(destination);
            source.dispose();

            rebuildGraphicsResources(engine);

            const sharedDepth = destination._depthStencilTexture!;
            expect(sharedDepth).toBeTruthy();
            expect(destination._generatedDepthShareSource).toBe(destination);
            engine.bindFramebuffer(destination);
            expect(bound().explicitDepth).toBe(resourceOf(sharedDepth));
        });

        it("rejects sharing an auto-generated depth buffer with a mismatched sample count before wrapping it", () => {
            const { engine, created } = createEngine({ shareGeneratedDepth: true });
            const source = engine.createRenderTargetTexture({ width: 64, height: 64 }, { samples: 1 }) as NativeRenderTargetWrapper;
            const destination = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false, samples: 4 }) as NativeRenderTargetWrapper;
            const sourceFramebuffer = source._framebuffer;
            const createdCount = created.length;

            expect(() => source.shareDepth(destination)).toThrow("must use the render target's sample count");

            expect(source._depthStencilTexture).toBeFalsy();
            expect(source._framebuffer).toBe(sourceFramebuffer);
            expect(destination._depthStencilTexture).toBeFalsy();
            expect(created).toHaveLength(createdCount);
        });

        it("releases cached per-mip framebuffers when the texture is recreated for a new sample count", () => {
            const { engine, released, bound } = createEngine();
            const rtWrapper = engine.createRenderTargetCubeTexture(64, { generateMipMaps: true }) as NativeRenderTargetWrapper;

            engine.bindFramebuffer(rtWrapper, 0, undefined, undefined, undefined, 1);
            const beforeMip = bound();
            engine.updateRenderTargetTextureSampleCount(rtWrapper, 4);
            engine.bindFramebuffer(rtWrapper, 0, undefined, undefined, undefined, 1);

            expect(released).toContain(beforeMip);
            expect(bound()).not.toBe(beforeMip);
            expect(bound().samples).toBe(4);
        });

        it("preserves authored cube mip storage across sample changes and rebuilding", () => {
            const { engine, nativeEngine } = createEngine({ multisampledMipmaps: true });
            const rtWrapper = engine.createRenderTargetCubeTexture(64, { createMipMaps: true, generateMipMaps: false }) as NativeRenderTargetWrapper;
            const texture = rtWrapper.texture!;

            engine.updateRenderTargetTextureSampleCount(rtWrapper, 4);
            expect(nativeEngine.initializeTexture.mock.lastCall![3]).toBe(true);
            expect(texture.generateMipMaps).toBe(false);

            (rtWrapper as any)._rebuild();
            expect(rtWrapper.texture).toBe(texture);
            expect(nativeEngine.initializeTexture.mock.lastCall![3]).toBe(true);
            expect(engine._hasMipStorage(texture)).toBe(true);
        });

        it("preserves allocation-only mip storage when rebuilding an MRT", () => {
            const { engine, nativeEngine } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 1, createMipMaps: true, generateMipMaps: false }
            ) as NativeRenderTargetWrapper;
            const texture = rtWrapper.textures![0];
            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([false]);
            nativeEngine.initializeTexture.mockClear();

            (rtWrapper as any)._rebuild();

            expect(rtWrapper.textures![0]).toBe(texture);
            expect(texture.generateMipMaps).toBe(false);
            expect(engine._hasMipStorage(texture)).toBe(true);
            expect(nativeEngine.initializeTexture.mock.lastCall![3]).toBe(true);
            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([false]);
        });

        it.each([
            [false, true],
            [true, false],
        ])("preserves mixed MRT generation policies [%s, %s] during context rebuilding", (first, second) => {
            const { engine, nativeEngine } = createEngine();
            const target = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 2, createMipMaps: true, generateMipMaps: first }
            ) as NativeRenderTargetWrapper;
            const textures = target.textures!.slice();
            textures[1].generateMipMaps = second;

            (target as any)._rebuild();

            expect(target.textures).toEqual(textures);
            expect(target.textures!.map((texture) => texture.generateMipMaps)).toEqual([first, second]);
            expect(target.textures!.every((texture) => engine._hasMipStorage(texture))).toBe(true);
            expect(nativeEngine.createMultiFrameBuffer.mock.lastCall![8]).toEqual([first, second]);
            for (const texture of target.textures!) {
                const allocations = nativeEngine.initializeTexture.mock.calls.filter((call: unknown[]) => call[0] === resourceOf(texture));
                expect(allocations.at(-1)![3]).toBe(true);
            }
        });

        it("rebuilds a multisampled render target with matching color and explicit depth samples", () => {
            const { engine, nativeEngine } = createEngine();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false, samples: 4 }) as NativeRenderTargetWrapper;
            rtWrapper.createDepthStencilTexture(0, false, false, 4);
            nativeEngine.initializeTexture.mockClear();
            nativeEngine.createFrameBuffer.mockClear();
            nativeEngine.createMultiFrameBuffer.mockClear();

            (rtWrapper as any)._rebuild();

            const colorSamples = new Map(nativeEngine.initializeTexture.mock.calls.map((call: unknown[]) => [call[0], call[7]]));
            expect([...colorSamples.values()]).toEqual([4]);
            for (const call of nativeEngine.createFrameBuffer.mock.calls) {
                if (call[0]) {
                    expect(colorSamples.get(call[0])).toBe(call[5]);
                }
            }
            for (const call of nativeEngine.createMultiFrameBuffer.mock.calls) {
                for (const color of call[0]) {
                    expect(colorSamples.get(color)).toBe(call[5]);
                }
            }
        });

        it("rebuilds a multisampled MRT with matching samples and per-attachment sRGB", () => {
            const { engine, nativeEngine } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 2, samples: 4, useSRGBBuffers: [false, true], generateDepthBuffer: false }
            ) as NativeRenderTargetWrapper;
            rtWrapper.createDepthStencilTexture(0, false, false, 4);
            nativeEngine.initializeTexture.mockClear();
            nativeEngine.createMultiFrameBuffer.mockClear();

            (rtWrapper as any)._rebuild();

            const allocations: { resource: unknown; srgb: unknown; samples: unknown }[] = nativeEngine.initializeTexture.mock.calls.map((call: unknown[]) => ({
                resource: call[0],
                srgb: call[6],
                samples: call[7],
            }));
            expect(allocations.map(({ srgb, samples }) => [srgb, samples])).toEqual([
                [false, 4],
                [true, 4],
            ]);
            const colorSamples = new Map(allocations.map(({ resource, samples }) => [resource, samples]));
            for (const call of nativeEngine.createMultiFrameBuffer.mock.calls) {
                for (const color of call[0]) {
                    expect(colorSamples.get(color)).toBe(call[5]);
                }
            }
        });

        it("preserves cube auto-mip policy when framebuffers are recreated", () => {
            const { engine, nativeEngine } = createEngine({ multisampledMipmaps: true });
            const rtWrapper = engine.createRenderTargetCubeTexture(64, { createMipMaps: true, generateMipMaps: false }) as NativeRenderTargetWrapper;

            expect(nativeEngine.createFrameBuffer.mock.calls.map((call: unknown[]) => call[8])).toEqual(new Array(6).fill(false));
            nativeEngine.createFrameBuffer.mockClear();
            engine.updateRenderTargetTextureSampleCount(rtWrapper, 4);
            expect(nativeEngine.createFrameBuffer.mock.calls.map((call: unknown[]) => call[8])).toEqual(new Array(6).fill(false));

            rtWrapper.createDepthStencilTexture(0, false, false, 4);
            nativeEngine.createFrameBuffer.mockClear();
            rtWrapper.setDepthStencilTexture(null);
            expect(nativeEngine.createFrameBuffer.mock.calls.map((call: unknown[]) => call[8])).toEqual(new Array(6).fill(false));

            nativeEngine.createFrameBuffer.mockClear();
            (rtWrapper as any)._rebuild();
            expect(nativeEngine.createFrameBuffer.mock.calls.map((call: unknown[]) => call[8])).toEqual(new Array(6).fill(false));
        });

        it("only filters depth textures that use a comparison function", () => {
            const { engine } = createEngine();
            const createDepth = (comparisonFunction: number) =>
                (engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper).createDepthStencilTexture(
                    comparisonFunction,
                    true
                );

            expect(createDepth(0).samplingMode).toBe(Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            expect(createDepth(Constants.LEQUAL).samplingMode).toBe(Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
        });

        it("records native depth formats and routes frame graph copies through the depth path", () => {
            const { engine } = createEngine();
            const depthOnlyTarget = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            const depthOnly = depthOnlyTarget.createDepthStencilTexture();
            const stencilTarget = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            const stencil = stencilTarget.createDepthStencilTexture(0, false, true);
            const explicitStencilTarget = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            const explicitStencil = explicitStencilTarget.createDepthStencilTexture(0, false, false, 1, Constants.TEXTUREFORMAT_DEPTH24_STENCIL8);

            expect(depthOnly.format).toBe(Constants.TEXTUREFORMAT_DEPTH32_FLOAT);
            expect(IsDepthTexture(depthOnly.format)).toBe(true);
            expect(HasStencilAspect(depthOnly.format)).toBe(false);
            expect(stencil.format).toBe(Constants.TEXTUREFORMAT_DEPTH24_STENCIL8);
            expect(HasStencilAspect(stencil.format)).toBe(true);
            expect(explicitStencil.format).toBe(Constants.TEXTUREFORMAT_DEPTH24_STENCIL8);
            expect(explicitStencilTarget._depthStencilTextureWithStencil).toBe(true);
            const mappedDepthOnly = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            expect(mappedDepthOnly.createDepthStencilTexture(0, false, false, 1, Constants.TEXTUREFORMAT_DEPTH24).format).toBe(Constants.TEXTUREFORMAT_DEPTH32_FLOAT);
            expect(mappedDepthOnly._depthStencilTextureWithStencil).toBe(false);
            const mappedStencil = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            expect(mappedStencil.createDepthStencilTexture(0, false, false, 1, Constants.TEXTUREFORMAT_DEPTH32FLOAT_STENCIL8).format).toBe(
                Constants.TEXTUREFORMAT_DEPTH24_STENCIL8
            );
            expect(mappedStencil._depthStencilTextureWithStencil).toBe(true);
            const unsupportedTarget = engine.createRenderTargetTexture({ width: 64, height: 64 }, { generateDepthBuffer: false }) as NativeRenderTargetWrapper;
            expect(() => unsupportedTarget.createDepthStencilTexture(0, false, false, 1, Constants.TEXTUREFORMAT_RGBA)).toThrow(
                `NativeEngine: depth texture format ${Constants.TEXTUREFORMAT_RGBA} is not supported.`
            );

            const colorCopy = {
                source: null,
                lodLevel: 0,
                effectWrapper: { drawWrapper: {}, onApplyObservable: { notifyObservers: vi.fn() } },
            };
            const depthCopy = {
                source: null,
                lodLevel: 0,
                effectWrapper: { drawWrapper: {}, onApplyObservable: { notifyObservers: vi.fn() } },
            };
            // Import the native depth textures through a real texture manager so the imported description is
            // derived from the native InternalTexture metadata.
            // The manager registers backbuffer system textures on construction; give the mocked engine a backbuffer size.
            Object.assign(engine, { getRenderWidth: () => 64, getRenderHeight: () => 64, getCreationOptions: () => ({}) });
            const textureManager = new FrameGraphTextureManager(engine, false, {} as Scene);
            const depthOnlyHandle = textureManager.importTexture("native depth", depthOnly);
            const stencilHandle = textureManager.importTexture("native depth stencil", stencil);
            const depthOnlyFormat = textureManager.getTextureDescription(depthOnlyHandle).options.formats![0];
            const stencilFormat = textureManager.getTextureDescription(stencilHandle).options.formats![0];
            expect(depthOnlyFormat).toBe(Constants.TEXTUREFORMAT_DEPTH32_FLOAT);
            expect(IsDepthTexture(depthOnlyFormat)).toBe(true);
            expect(HasStencilAspect(depthOnlyFormat)).toBe(false);
            expect(stencilFormat).toBe(Constants.TEXTUREFORMAT_DEPTH24_STENCIL8);
            expect(HasStencilAspect(stencilFormat)).toBe(true);

            const context = Object.assign(Object.create(FrameGraphRenderContext.prototype), {
                _textureManager: textureManager,
                _copyTexture: colorCopy,
                _copyDepthTexture: depthCopy,
                applyFullScreenEffect: vi.fn(),
            }) as FrameGraphRenderContext;

            context.copyTexture(depthOnlyHandle);
            expect(depthCopy.source).toBe(depthOnly);
            expect(colorCopy.source).toBeNull();

            context.copyTexture(stencilHandle);
            expect(depthCopy.source).toBe(stencil);
            expect(colorCopy.source).toBeNull();
        });

        it("keeps stencil disabled while cached stencil parameters change", () => {
            const { engine, commands } = createEngine();
            Object.assign(engine as any, {
                _stencilTest: false,
                _stencilMask: 0xff,
                _stencilOpStencilFail: Constants.KEEP,
                _stencilOpDepthFail: Constants.KEEP,
                _stencilOpStencilDepthPass: Constants.KEEP,
                _stencilFunc: Constants.ALWAYS,
                _stencilFuncRef: 0,
                _stencilFuncMask: 0xff,
            });

            engine.setStencilFunction(Constants.NEVER);
            expect(commands).toHaveLength(0);
            engine.setStencilBuffer(true);
            expect(commands).toHaveLength(1);
            engine.setStencilFunctionMask(0x7f);
            expect(commands).toHaveLength(2);
            engine.setStencilBuffer(false);
            expect(commands).toHaveLength(3);

            engine.setStencilFunction(Constants.ALWAYS);
            engine.setStencilFunctionReference(3);
            engine.setStencilFunctionMask(0x3f);
            engine.setStencilMask(0x1f);
            engine.setStencilOperationFail(Constants.REPLACE);
            engine.setStencilOperationDepthFail(Constants.INCR);
            engine.setStencilOperationPass(Constants.DECR);

            expect(commands).toHaveLength(3);
            engine.setStencilBuffer(true);
            expect(commands).toHaveLength(4);
            expect(commands.at(-1)?.at(-1)).toBe(0x3f);
        });

        it("reapplies MRT depth sampling after recreating flat and layered depth textures", () => {
            for (const layered of [false, true]) {
                const { engine } = createEngine();
                const rtWrapper = engine.createMultipleRenderTarget(
                    { width: 64, height: 64 },
                    layered ? { textureCount: 1, targetTypes: [Constants.TEXTURE_2D_ARRAY], layerCounts: [3] } : { textureCount: 1, generateDepthBuffer: false }
                ) as NativeRenderTargetWrapper;
                rtWrapper.createDepthStencilTexture(Constants.LEQUAL, false, false, 1);
                const depth = rtWrapper._depthStencilTexture!;
                depth.samplingMode = Constants.TEXTURE_TRILINEAR_SAMPLINGMODE;
                const setSampling = vi.fn();
                (engine as any)._setTextureSampling = setSampling;
                const updateComparison = vi.spyOn(engine, "updateTextureComparisonFunction");

                engine.updateMultipleRenderTargetTextureSampleCount(rtWrapper, 4);
                if (layered) {
                    engine.bindFramebuffer(rtWrapper);
                }

                expect(setSampling).toHaveBeenCalledWith(resourceOf(depth), expect.anything());
                expect(updateComparison).toHaveBeenCalledWith(depth, Constants.LEQUAL);
            }
        });

        it("honors createMipMaps and sRGB for cube internal textures", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine._createInternalTexture({ width: 64, height: 64 }, { isCube: true, createMipMaps: true, useSRGBBuffer: true });

            const call = nativeEngine.initializeTexture.mock.lastCall!;
            expect([call[3], call[6], call[8]]).toEqual([true, true, true]);
            expect(texture._useSRGBBuffer).toBe(true);
        });

        it("keeps public RawTexture3D updates inverted", () => {
            const { engine, nativeEngine } = createEngine();
            const initial = new Uint8Array(4 * 4 * 4 * 4);
            const updated = new Uint8Array(initial.length);
            const internalTexture = engine.createRawTexture3D(initial, 4, 4, 4, Constants.TEXTUREFORMAT_RGBA, false, true, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const publicTexture = Object.assign(Object.create(RawTexture3D.prototype), {
                _texture: internalTexture,
                _getEngine: () => engine,
            }) as RawTexture3D;

            publicTexture.update(updated);

            expect(nativeEngine.loadRawTexture3D.mock.calls.map((call: unknown[]) => call[7])).toEqual([true, true]);
            expect(internalTexture.invertY).toBe(true);
        });

        it("updates raw 2D arrays natively, including individual mip levels", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine.createRawTexture2DArray(null, 4, 4, 2, Constants.TEXTUREFORMAT_RGBA, true, false, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE);
            const base = new Uint8Array(4 * 4 * 4 * 2);
            engine.updateRawTexture2DArray(texture, base, Constants.TEXTUREFORMAT_RGBA, true);

            const baseCall = nativeEngine.loadRawTexture2DArray.mock.lastCall!;
            expect([baseCall[1], baseCall[2], baseCall[3], baseCall[4], baseCall[6], baseCall[7]]).toEqual([base, 4, 4, 2, true, true]);
            expect(texture._bufferView).toBe(base);

            const mip1 = new Uint8Array(2 * 2 * 4 * 2).map((_, i) => i);
            engine.updateRawTexture2DArray(texture, mip1, Constants.TEXTUREFORMAT_RGBA, true, null, Constants.TEXTURETYPE_UNSIGNED_BYTE, 1);

            const layerCalls = nativeEngine.updateTextureData.mock.calls;
            expect(layerCalls.map((call: unknown[]) => call.slice(2))).toEqual([
                [0, 0, 2, 2, 0, 1, true, false],
                [0, 0, 2, 2, 1, 1, true, false],
            ]);
            expect(Array.from(layerCalls[1][1] as Uint8Array)).toEqual(Array.from(mip1.subarray(16)));
            expect(Array.from(texture._bufferViewArray![1] as Uint8Array)).toEqual(Array.from(mip1));
            expect(texture._bufferView).toBe(base);

            // Rebuilds replay the cached mips with the base descriptor, unaffected by later edits to the caller's buffer.
            mip1.fill(0);
            nativeEngine.loadRawTexture2DArray.mockClear();
            nativeEngine.updateTextureData.mockClear();
            texture._rebuild();
            expect(nativeEngine.loadRawTexture2DArray.mock.lastCall![1]).toBe(base);
            expect(nativeEngine.loadRawTexture2DArray.mock.lastCall![7]).toBe(true);
            expect(nativeEngine.updateTextureData.mock.calls.map((call: unknown[]) => call[8])).toEqual([true, true]);
            expect(Array.from(nativeEngine.updateTextureData.mock.calls[1][1] as Uint8Array)).toEqual(Array.from({ length: 16 }, (_, i) => i + 16));

            // A regenerating base upload replaces the cached mips, so rebuilds must not replay them.
            const newBase = new Uint8Array(base.length);
            engine.updateRawTexture2DArray(texture, newBase, Constants.TEXTUREFORMAT_RGBA, false);
            expect(texture._bufferViewArray).toBeNull();
            expect(texture._bufferView).toBe(newBase);
        });

        it("keeps creation state of raw 2D arrays for mip updates and rebuilds", () => {
            const { engine } = createEngine();
            const data = new Uint8Array(4 * 4 * 4 * 2);
            const texture = engine.createRawTexture2DArray(data, 4, 4, 2, Constants.TEXTUREFORMAT_RGBA, true, true, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE);

            expect(texture.invertY).toBe(true);
            expect(texture._bufferView).toBe(data);
        });

        it("regenerates layer mips for image uploads even while generateMipMaps is toggled off", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine.createRawTexture2DArray(null, 4, 4, 3, Constants.TEXTUREFORMAT_RGBA, true, false, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE);
            const pixels = new Uint8Array(4 * 4 * 4);

            texture.generateMipMaps = false;
            engine.updateTextureArrayLayerFromImageSource(texture, { data: pixels, width: 4, height: 4 } as any, 2, true);

            expect(nativeEngine.updateTextureData.mock.lastCall!.slice(1)).toEqual([pixels, 0, 0, 4, 4, 2, 0, true, true]);
            expect(() => engine.updateTextureArrayLayerFromImageSource(texture, { data: pixels, width: 2, height: 2 } as any, 0)).toThrow(/does not match/);
            expect(() => engine.updateTextureArrayLayerFromImageSource(texture, { width: 4, height: 4 } as any, 0)).toThrow(/createImageBitmap/);
        });

        it("validates raw 2D array mip updates before keeping rebuild state", () => {
            const { engine, nativeEngine } = createEngine();
            const data = new Uint8Array(4 * 4 * 4 * 2);
            const texture = engine.createRawTexture2DArray(data, 4, 4, 2, Constants.TEXTUREFORMAT_RGBA, true, false, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE);
            const mip1 = new Uint8Array(2 * 2 * 4 * 2);
            const update = (bytes: ArrayBufferView, mipLevel: number, invertY = false, type: number = Constants.TEXTURETYPE_UNSIGNED_BYTE) =>
                engine.updateRawTexture2DArray(texture, bytes, Constants.TEXTUREFORMAT_RGBA, invertY, null, type, mipLevel);

            expect(() => update(mip1, -1)).toThrow(/invalid mip level/);
            expect(() => update(mip1, 1.5)).toThrow(/invalid mip level/);
            expect(() => update(mip1, 3)).toThrow(/out of range/);
            expect(() => update(mip1.subarray(1), 1)).toThrow(/do not hold/);
            expect(() => update(mip1, 1, true)).toThrow(/same invertY/);
            expect(() => update(new Float32Array(mip1.length), 1, false, Constants.TEXTURETYPE_FLOAT)).toThrow(/format or type/);

            // A runtime without updateTextureData rejects the update without recording it for rebuilds.
            const updateTextureData = nativeEngine.updateTextureData;
            nativeEngine.updateTextureData = undefined;
            expect(() => update(mip1, 1)).toThrow(/updateTextureData/);
            nativeEngine.updateTextureData = updateTextureData;
            expect(nativeEngine.updateTextureData).not.toHaveBeenCalled();
            expect(texture._bufferViewArray).toBeNull();
            expect(texture.invertY).toBe(false);

            nativeEngine.loadRawTexture2DArray.mockClear();
            texture._rebuild();
            expect(nativeEngine.loadRawTexture2DArray).toHaveBeenCalledTimes(1);
            expect(nativeEngine.loadRawTexture2DArray.mock.lastCall![1]).toBe(data);
            expect(nativeEngine.updateTextureData).not.toHaveBeenCalled();

            const noMips = engine.createRawTexture2DArray(data, 4, 4, 2, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            expect(() => engine.updateRawTexture2DArray(noMips, mip1, Constants.TEXTUREFORMAT_RGBA, false, null, Constants.TEXTURETYPE_UNSIGNED_BYTE, 1)).toThrow(/out of range/);
        });

        it("restores image-populated raw 2D array layers after a device reset", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine.createRawTexture2DArray(null, 2, 2, 2, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const pixels = new Uint8Array(2 * 2 * 4).map((_, i) => i + 1);
            const bitmap: any = { data: pixels, width: 2, height: 2 };

            engine.updateTextureArrayLayerFromImageSource(texture, bitmap, 1, true);
            // Closing the bitmap releases its pixels.
            pixels.fill(0);
            bitmap.data = undefined;

            nativeEngine.loadRawTexture2DArray.mockClear();
            texture._rebuild();
            const rebuiltBase = nativeEngine.loadRawTexture2DArray.mock.lastCall![1] as Uint8Array;
            // Layer 0 was never written; layer 1 is stored bottom row first to match the invertY upload.
            expect(Array.from(rebuiltBase)).toEqual([...new Array(16).fill(0), 9, 10, 11, 12, 13, 14, 15, 16, 1, 2, 3, 4, 5, 6, 7, 8]);
            expect(nativeEngine.loadRawTexture2DArray.mock.lastCall![7]).toBe(false);

            // Replacing a layer of a byte-backed array keeps the other layers and leaves the caller's data alone.
            const data = new Uint8Array(2 * 2 * 4 * 2).fill(7);
            const byteBacked = engine.createRawTexture2DArray(data, 2, 2, 2, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            // RGB bitmaps are widened like the native upload does.
            engine.updateTextureArrayLayerFromImageSource(byteBacked, { data: new Uint8Array(2 * 2 * 3).fill(3), width: 2, height: 2 } as any, 0);
            expect(Array.from(data)).toEqual(new Array(32).fill(7));
            nativeEngine.loadRawTexture2DArray.mockClear();
            byteBacked._rebuild();
            expect(Array.from(nativeEngine.loadRawTexture2DArray.mock.lastCall![1] as Uint8Array)).toEqual([...new Array(4).fill([3, 3, 3, 255]).flat(), ...new Array(16).fill(7)]);
        });

        it("keeps regenerated layer mips when replaying cached raw 2D array mips", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine.createRawTexture2DArray(
                new Uint8Array(4 * 4 * 4 * 2),
                4,
                4,
                2,
                Constants.TEXTUREFORMAT_RGBA,
                true,
                false,
                Constants.TEXTURE_TRILINEAR_SAMPLINGMODE
            );
            const mip1 = new Uint8Array(2 * 2 * 4 * 2);
            engine.updateRawTexture2DArray(texture, mip1, Constants.TEXTUREFORMAT_RGBA, false, null, Constants.TEXTURETYPE_UNSIGNED_BYTE, 1);
            // The layer upload regenerates layer 1's mips after the explicit mip 1 upload.
            engine.updateTextureArrayLayerFromImageSource(texture, { data: new Uint8Array(4 * 4 * 4), width: 4, height: 4 } as any, 1);

            nativeEngine.updateTextureData.mockClear();
            texture._rebuild();
            expect(nativeEngine.updateTextureData.mock.calls.map((call: unknown[]) => [call[6], call[7]])).toEqual([[0, 1]]);

            // A newer explicit mip upload covers every layer again.
            engine.updateRawTexture2DArray(texture, mip1, Constants.TEXTUREFORMAT_RGBA, false, null, Constants.TEXTURETYPE_UNSIGNED_BYTE, 1);
            nativeEngine.updateTextureData.mockClear();
            texture._rebuild();
            expect(nativeEngine.updateTextureData.mock.calls.map((call: unknown[]) => [call[6], call[7]])).toEqual([
                [0, 1],
                [1, 1],
            ]);
        });

        it("rejects undersized raw 2D array mips and keeps the previous mip for rebuilds", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine.createRawTexture2DArray(
                new Uint8Array(4 * 4 * 4 * 2),
                4,
                4,
                2,
                Constants.TEXTUREFORMAT_RGBA,
                true,
                false,
                Constants.TEXTURE_TRILINEAR_SAMPLINGMODE
            );
            const update = (bytes: ArrayBufferView) =>
                engine.updateRawTexture2DArray(texture, bytes, Constants.TEXTUREFORMAT_RGBA, false, null, Constants.TEXTURETYPE_UNSIGNED_BYTE, 1);
            update(new Uint8Array(2 * 2 * 4 * 2).fill(5));
            const snapshot = texture._bufferViewArray![1];

            // Same-size updates reuse the engine-owned snapshot with the latest bytes.
            const mip1 = new Uint8Array(2 * 2 * 4 * 2).map((_, i) => i);
            update(mip1);
            expect(texture._bufferViewArray![1]).toBe(snapshot);

            // Two bytes split evenly across two layers, but neither holds a 2x2 RGBA8 mip.
            nativeEngine.updateTextureData.mockClear();
            expect(() => update(new Uint8Array(2))).toThrow(/do not hold/);
            expect(nativeEngine.updateTextureData).not.toHaveBeenCalled();

            // Rebuilding right after the rejection replays the last successful mip for both layers.
            texture._rebuild();
            expect(nativeEngine.updateTextureData.mock.calls.map((call: unknown[]) => Array.from(call[1] as Uint8Array))).toEqual([
                Array.from(mip1.subarray(0, 16)),
                Array.from(mip1.subarray(16)),
            ]);

            // A null base update reinitializes the array, so nothing earlier is replayed.
            nativeEngine.loadRawTexture2DArray.mockClear();
            engine.updateRawTexture2DArray(texture, null, Constants.TEXTUREFORMAT_RGBA, false);
            expect(nativeEngine.loadRawTexture2DArray.mock.lastCall![1]).toBeNull();
            expect(texture._bufferView).toBeNull();
            expect(texture._bufferViewArray).toBeNull();
        });

        it("restores layers and authored mips of non-RGBA8 raw 2D arrays after a device reset", () => {
            const { engine, nativeEngine } = createEngine();
            const base = new Uint8Array(2 * 2 * 4 * 2).fill(7);
            const texture = engine.createRawTexture2DArray(base, 2, 2, 2, Constants.TEXTUREFORMAT_BGRA, true, false, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE);
            const mip1 = new Uint8Array(4 * 2).map((_, i) => i + 1);
            engine.updateRawTexture2DArray(texture, mip1, Constants.TEXTUREFORMAT_BGRA, false, null, Constants.TEXTURETYPE_UNSIGNED_BYTE, 1);
            engine.updateTextureArrayLayerFromImageSource(texture, { data: new Uint8Array(2 * 2 * 4).fill(9), width: 2, height: 2 } as any, 1);

            nativeEngine.loadRawTexture2DArray.mockClear();
            nativeEngine.updateTextureData.mockClear();
            texture._rebuild();
            expect(Array.from(nativeEngine.loadRawTexture2DArray.mock.lastCall![1] as Uint8Array)).toEqual([...new Array(16).fill(7), ...new Array(16).fill(9)]);
            // Layer 1's regenerated mip is kept; layer 0 gets its authored mip back.
            expect(nativeEngine.updateTextureData.mock.calls.map((call: unknown[]) => [Array.from(call[1] as Uint8Array), call[6], call[7]])).toEqual([[[1, 2, 3, 4], 0, 1]]);

            // RGB float arrays are stored as RGBA32F, so retained RGB layers are widened with an alpha of 1.
            const rgbFloat = engine.createRawTexture2DArray(
                null,
                1,
                1,
                2,
                Constants.TEXTUREFORMAT_RGB,
                false,
                false,
                Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                null,
                Constants.TEXTURETYPE_FLOAT
            );
            engine.updateTextureArrayLayerFromImageSource(rgbFloat, { data: new Float32Array([0.25, 0.5, 0.75]), width: 1, height: 1 } as any, 1);
            rgbFloat._rebuild();
            const rebuilt = nativeEngine.loadRawTexture2DArray.mock.lastCall![1] as Uint8Array;
            expect(Array.from(new Float32Array(rebuilt.buffer, rebuilt.byteOffset, rebuilt.byteLength / 4))).toEqual([0, 0, 0, 0, 0.25, 0.5, 0.75, 1]);

            // Layers a rebuild could not reproduce are rejected before anything is written.
            nativeEngine.updateTextureData.mockClear();
            expect(() => engine.updateTextureArrayLayerFromImageSource(texture, { data: new Uint8Array(2 * 2 * 3), width: 2, height: 2 } as any, 0)).toThrow(/cannot be stored/);
            expect(nativeEngine.updateTextureData).not.toHaveBeenCalled();
        });

        it("rebuilds raw volume and cube textures from their latest data", () => {
            const { engine, nativeEngine } = createEngine();
            const data = new Uint8Array(4 * 4 * 4 * 4);
            const texture3D = engine.createRawTexture3D(data, 4, 4, 4, Constants.TEXTUREFORMAT_RGBA, false, true, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const updated = new Uint8Array(data.length);
            engine.updateRawTexture3D(texture3D, updated, Constants.TEXTUREFORMAT_RGBA, true);
            const texture3DIdentity = texture3D;
            texture3D._rebuild();
            expect(texture3D).toBe(texture3DIdentity);
            expect(nativeEngine.loadRawTexture3D.mock.lastCall![1]).toBe(updated);

            const faces = Array.from({ length: 6 }, () => new Uint8Array(4 * 4 * 4));
            const cube = engine.createRawCubeTexture(
                faces,
                4,
                Constants.TEXTUREFORMAT_RGBA,
                Constants.TEXTURETYPE_UNSIGNED_BYTE,
                false,
                false,
                Constants.TEXTURE_NEAREST_SAMPLINGMODE
            );
            const updatedFaces = Array.from({ length: 6 }, () => new Uint8Array(4 * 4 * 4));
            engine.updateRawCubeTexture(cube, updatedFaces, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE, false);
            const cubeIdentity = cube;
            nativeEngine.updateTextureData.mockClear();
            cube._rebuild();
            expect(cube).toBe(cubeIdentity);
            expect(nativeEngine.updateTextureData.mock.calls.map((call: unknown[]) => call[1])).toEqual(updatedFaces);
        });

        it("reallocates raw cube storage before public format and type changes", () => {
            const { engine, nativeEngine } = createEngine();
            const byteFaces = Array.from({ length: 6 }, () => new Uint8Array(4 * 4 * 4));
            const internalTexture = engine.createRawCubeTexture(
                byteFaces,
                4,
                Constants.TEXTUREFORMAT_RGBA,
                Constants.TEXTURETYPE_UNSIGNED_BYTE,
                false,
                false,
                Constants.TEXTURE_NEAREST_SAMPLINGMODE
            );
            const publicTexture = Object.assign(Object.create(RawCubeTexture.prototype), { _texture: internalTexture }) as RawCubeTexture;
            nativeEngine.initializeTexture.mockClear();

            const floatFaces = Array.from({ length: 6 }, () => new Float32Array(4 * 4 * 4));
            publicTexture.update(floatFaces, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_FLOAT, false);
            expect(nativeEngine.initializeTexture.mock.lastCall![4]).toBe("TEXTURE_FORMAT_RGBA32F");
            expect([internalTexture.format, internalTexture.type]).toEqual([Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_FLOAT]);

            const rgFaces = Array.from({ length: 6 }, () => new Uint8Array(4 * 4 * 2));
            publicTexture.update(rgFaces, Constants.TEXTUREFORMAT_RG, Constants.TEXTURETYPE_UNSIGNED_BYTE, false);
            expect(nativeEngine.initializeTexture.mock.lastCall![4]).toBe("TEXTURE_FORMAT_RG8");
            expect([internalTexture.format, internalTexture.type]).toEqual([Constants.TEXTUREFORMAT_RG, Constants.TEXTURETYPE_UNSIGNED_BYTE]);
            expect(nativeEngine.initializeTexture).toHaveBeenCalledTimes(2);
        });

        it("rejects compressed raw cube creation and updates before mutation", () => {
            const { engine, nativeEngine } = createEngine();
            const faces = Array.from({ length: 6 }, () => new Uint8Array(8));
            const compression = "COMPRESSED_RGBA_S3TC_DXT1_EXT";

            expect(() =>
                engine.createRawCubeTexture(
                    faces,
                    4,
                    Constants.TEXTUREFORMAT_RGBA,
                    Constants.TEXTURETYPE_UNSIGNED_BYTE,
                    false,
                    false,
                    Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                    compression
                )
            ).toThrow("compressed raw cube uploads are not supported");
            expect(nativeEngine.initializeTexture).not.toHaveBeenCalled();

            const texture = engine.createRawCubeTexture(
                faces,
                4,
                Constants.TEXTUREFORMAT_RGBA,
                Constants.TEXTURETYPE_UNSIGNED_BYTE,
                false,
                false,
                Constants.TEXTURE_NEAREST_SAMPLINGMODE
            );
            const previousBuffer = texture._bufferViewArray;
            nativeEngine.updateTextureData.mockClear();
            expect(() => engine.updateRawCubeTexture(texture, faces, Constants.TEXTUREFORMAT_RG, Constants.TEXTURETYPE_FLOAT, true, compression)).toThrow(
                "compressed raw cube uploads are not supported"
            );
            expect([texture.format, texture.type, texture.invertY, texture._compression, texture._bufferViewArray]).toEqual([
                Constants.TEXTUREFORMAT_RGBA,
                Constants.TEXTURETYPE_UNSIGNED_BYTE,
                false,
                null,
                previousBuffer,
            ]);
            expect(nativeEngine.updateTextureData).not.toHaveBeenCalled();
        });

        it("rejects compressed raw volume creation and updates before allocation or mutation", () => {
            const { engine, nativeEngine } = createEngine();
            const data = new Uint8Array(4 * 4 * 4 * 4);
            const compression = "COMPRESSED_RGBA_S3TC_DXT1_EXT";
            const cachedTextures = engine._internalTexturesCache.length;

            expect(() => engine.createRawTexture3D(data, 4, 4, 4, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, compression)).toThrow(
                "compressed raw volume uploads are not supported"
            );
            expect(nativeEngine.initializeTexture).not.toHaveBeenCalled();
            expect(nativeEngine.loadRawTexture3D).not.toHaveBeenCalled();
            expect(engine._internalTexturesCache.length).toBe(cachedTextures);

            const texture = engine.createRawTexture3D(data, 4, 4, 4, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const previousBuffer = texture._bufferView;
            nativeEngine.loadRawTexture3D.mockClear();
            expect(() => engine.updateRawTexture3D(texture, new Uint8Array(data.length), Constants.TEXTUREFORMAT_RG, true, compression, Constants.TEXTURETYPE_FLOAT)).toThrow(
                "compressed raw volume uploads are not supported"
            );
            expect([texture.format, texture.type, texture.invertY, texture._compression, texture._bufferView]).toEqual([
                Constants.TEXTUREFORMAT_RGBA,
                Constants.TEXTURETYPE_UNSIGNED_BYTE,
                false,
                null,
                previousBuffer,
            ]);
            expect(nativeEngine.loadRawTexture3D).not.toHaveBeenCalled();
            expect(nativeEngine.initializeTexture).not.toHaveBeenCalled();
        });

        it("preserves sRGB volume allocation through rebuilding", () => {
            const { engine, nativeEngine } = createEngine();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 4 }, { useSRGBBuffer: true }) as NativeRenderTargetWrapper;

            expect(rtWrapper.texture!._useSRGBBuffer).toBe(true);
            expect(nativeEngine.initializeTexture.mock.lastCall![6]).toBe(true);

            (rtWrapper as any)._rebuild();

            expect(rtWrapper.texture!._useSRGBBuffer).toBe(true);
            expect(nativeEngine.initializeTexture.mock.lastCall![6]).toBe(true);
        });

        it("honors boolean mipmap options for volume render targets", () => {
            const { engine, nativeEngine } = createEngine();
            const booleanTarget = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 4 }, true);
            const booleanAllocation = nativeEngine.initializeTexture.mock.lastCall!;
            const objectTarget = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 4 }, { generateMipMaps: true });
            const objectAllocation = nativeEngine.initializeTexture.mock.lastCall!;

            expect(booleanTarget.texture!.generateMipMaps).toBe(true);
            expect(objectTarget.texture!.generateMipMaps).toBe(true);
            expect(booleanAllocation[3]).toBe(true);
            expect(objectAllocation[3]).toBe(true);
        });

        it("rebuilds a 3D render target as a bindable volume", () => {
            const { engine, nativeEngine } = createEngine();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64, depth: 4 }, {}) as NativeRenderTargetWrapper;
            const texture = rtWrapper.texture!;

            (rtWrapper as any)._rebuild();
            engine.bindFramebuffer(rtWrapper, undefined, 32, 32, true, 1, 2);

            expect(rtWrapper.texture).toBe(texture);
            expect(rtWrapper.is3D).toBe(true);
            expect(rtWrapper.texture!.is3D).toBe(true);
            expect(rtWrapper.texture!.depth).toBe(4);
            expect(nativeEngine.initializeTexture.mock.lastCall!.slice(9)).toEqual([4, true]);
            expect(nativeEngine.createFrameBuffer.mock.lastCall!.slice(6, 8)).toEqual([2, 1]);
        });

        it("does not compact missing layered MRT attachments", () => {
            const { engine, bound } = createEngine();
            const rtWrapper = engine.createMultipleRenderTarget(
                { width: 64, height: 64 },
                { textureCount: 3, targetTypes: [Constants.TEXTURE_CUBE_MAP, -1, Constants.TEXTURE_2D], faceIndex: [2, 0, 0] }
            ) as NativeRenderTargetWrapper;

            expect(() => engine.bindFramebuffer(rtWrapper)).toThrow("until every color attachment is assigned");

            const middle = engine._createInternalTexture({ width: 64, height: 64 }, {});
            rtWrapper.setTexture(middle, 1, false);
            engine.bindFramebuffer(rtWrapper);

            expect(bound().colors).toEqual(rtWrapper.textures!.map(resourceOf));
            expect(bound().layers).toEqual([2, 0, 0]);
        });

        it("forgets frame graph framebuffer bookkeeping on context restoration", () => {
            const { engine } = createEngine();
            Object.assign(engine, {
                _clearEmptyResources: () => {},
                _rebuildGraphicsResources: () => {},
                _flagContextRestored: () => {},
                _depthCullingState: {},
                _stencilState: {},
            });
            const refCount = (engine as any)._frameGraphFramebufferRefCount as Map<unknown, unknown>;
            for (let i = 0; i < 3; i++) {
                const rtWrapper = engine.createMultipleRenderTarget({ width: 64, height: 64 }, { textureCount: 1, dontCreateTextures: true }) as NativeRenderTargetWrapper;
                const texture = engine._createInternalTexture({ width: 64, height: 64 }, {});
                rtWrapper.setTexture(texture, 0, false);
                engine.bindFramebuffer(rtWrapper);
                expect(refCount.size).toBe(1);

                (engine as any)._restoreEngineAfterContextLost();

                expect(refCount.size).toBe(0);
                expect((texture._hardwareTexture as any)._frameGraphFramebuffer).toBeNull();
            }
        });

        it("applies wrapping mode changes to the native texture", () => {
            const { engine, commands } = createEngine();
            const texture = engine._createInternalTexture({ width: 64, height: 64 }, {});

            engine.updateTextureWrappingMode(texture, Constants.TEXTURE_CLAMP_ADDRESSMODE);
            engine.updateTextureWrappingMode(texture, null, Constants.TEXTURE_MIRROR_ADDRESSMODE);
            engine._bindTexture(0, texture);

            expect(commands.filter((command) => command[0] === "COMMAND_SETTEXTUREWRAPMODE")).toEqual([
                ["COMMAND_SETTEXTUREWRAPMODE", resourceOf(texture), "ADDRESS_MODE_CLAMP", "ADDRESS_MODE_WRAP", "ADDRESS_MODE_WRAP"],
                ["COMMAND_SETTEXTUREWRAPMODE", resourceOf(texture), "ADDRESS_MODE_CLAMP", "ADDRESS_MODE_MIRROR", "ADDRESS_MODE_WRAP"],
            ]);
            expect(commands.at(-1)).toEqual(["COMMAND_SETTEXTURE", { id: "uniform-0" }, resourceOf(texture)]);
        });

        it("uploads decoded mip levels into the requested level", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine._createInternalTexture({ width: 4, height: 4 }, {});
            texture.width = 2;
            texture.height = 2;
            const mip = new Uint8Array(2 * 2 * 4);

            engine._uploadDataToTextureDirectly(texture, mip, 0, 1);

            expect(nativeEngine.loadRawTexture).not.toHaveBeenCalled();
            expect(nativeEngine.updateTextureData).toHaveBeenCalledWith(resourceOf(texture), mip, 0, 0, 2, 2, 0, 1, texture.invertY, false);
        });

        it("allocates an empty raw texture through an ordered upload, then uses sub-texture updates", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine.createRawTexture(null, 4, 2, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const full = new Uint8Array(4 * 2 * 4);
            const row = new Uint8Array(4 * 4);

            engine.updateTextureData(texture, full, 0, 0, 4, 2);
            engine.updateTextureData(texture, row, 0, 1, 4, 1);
            engine.updateTextureData(texture, full, 0, 0, 4, 2);

            expect(nativeEngine.loadRawTexture.mock.calls.map((call: unknown[]) => [call[1], call[2], call[3]])).toEqual([[full, 4, 2]]);
            expect(nativeEngine.updateTextureData.mock.calls.map((call: unknown[]) => [call[1], call[3], call[5]])).toEqual([
                [row, 1, 1],
                [full, 0, 2],
            ]);
        });

        it("keeps a subrectangle visible after a complete update once draw encoding has started", () => {
            const { engine, nativeEngine } = createEngine();
            const width = 4;
            const height = 2;
            const pixels = new Uint8Array(width * height * 4);
            const commandOrderedUpdates: Array<() => void> = [];
            const viewOrderedUploads: Array<() => void> = [];
            let drawEncodingStarted = false;
            const applyRect = (data: ArrayBufferView, xOffset: number, yOffset: number, updateWidth: number, updateHeight: number) => {
                const source = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
                for (let row = 0; row < updateHeight; row++) {
                    const sourceOffset = row * updateWidth * 4;
                    const destinationOffset = ((yOffset + row) * width + xOffset) * 4;
                    pixels.set(source.subarray(sourceOffset, sourceOffset + updateWidth * 4), destinationOffset);
                }
            };
            nativeEngine.loadRawTexture.mockImplementation((_resource: unknown, data: ArrayBufferView) => {
                const upload = () => applyRect(data, 0, 0, width, height);
                if (drawEncodingStarted) {
                    viewOrderedUploads.push(upload);
                } else {
                    upload();
                }
            });
            nativeEngine.updateTextureData.mockImplementation(
                (_resource: unknown, data: ArrayBufferView, xOffset: number, yOffset: number, updateWidth: number, updateHeight: number) => {
                    commandOrderedUpdates.push(() => applyRect(data, xOffset, yOffset, updateWidth, updateHeight));
                }
            );

            const initial = new Uint8Array(width * height * 4);
            const texture = engine.createRawTexture(initial, 4, 2, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const red = new Uint8Array(width * height * 4);
            const green = new Uint8Array(2 * 1 * 4);
            for (let offset = 0; offset < red.length; offset += 4) {
                red.set([255, 0, 0, 255], offset);
            }
            for (let offset = 0; offset < green.length; offset += 4) {
                green.set([0, 255, 0, 255], offset);
            }

            drawEncodingStarted = true;
            engine.updateTextureData(texture, red, 0, 0, width, height);
            engine.updateTextureData(texture, green, 1, 0, 2, 1);

            commandOrderedUpdates.forEach((update) => update());
            viewOrderedUploads.forEach((upload) => upload());

            expect(Array.from({ length: width * height }, (_, index) => Array.from(pixels.subarray(index * 4, index * 4 + 4)))).toEqual([
                [255, 0, 0, 255],
                [0, 255, 0, 255],
                [0, 255, 0, 255],
                [255, 0, 0, 255],
                [255, 0, 0, 255],
                [255, 0, 0, 255],
                [255, 0, 0, 255],
                [255, 0, 0, 255],
            ]);
        });

        it("keeps complete updates on non-raw and mip-chain textures on the sub-texture path", () => {
            const { engine, nativeEngine } = createEngine();
            const nonRaw = engine._createInternalTexture({ width: 4, height: 2 }, {}, true, InternalTextureSource.Url);
            const mipChain = engine.createRawTexture(new Uint8Array(4 * 2 * 4), 4, 2, Constants.TEXTUREFORMAT_RGBA, true, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const authoredMipChain = engine.createRawTexture(new Uint8Array(4 * 2 * 4), 4, 2, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            (engine as any)._setHasMipStorage(authoredMipChain, true);
            const full = new Uint8Array(4 * 2 * 4);
            nativeEngine.loadRawTexture.mockClear();
            nativeEngine.updateTextureData.mockClear();

            engine.updateTextureData(nonRaw, full, 0, 0, 4, 2);
            engine.updateTextureData(mipChain, full, 0, 0, 4, 2);
            engine.updateTextureData(authoredMipChain, full, 0, 0, 4, 2);

            expect(nativeEngine.loadRawTexture).not.toHaveBeenCalled();
            expect(nativeEngine.updateTextureData.mock.calls.map((call: unknown[]) => call[0])).toEqual([resourceOf(nonRaw), resourceOf(mipChain), resourceOf(authoredMipChain)]);
        });

        it("honors generateMipMaps on an ordered complete raw upload", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine.createRawTexture(null, 4, 2, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const full = new Uint8Array(4 * 2 * 4);

            engine.updateTextureData(texture, full, 0, 0, 4, 2, 0, 0, true);

            expect(nativeEngine.loadRawTexture.mock.lastCall![5]).toBe(true);
            expect(engine._hasMipStorage(texture)).toBe(true);
            expect(nativeEngine.updateTextureData).not.toHaveBeenCalled();
        });

        it("keeps complete updates working after an empty raw texture rebuild", () => {
            const { engine, nativeEngine } = createEngine();
            const texture = engine.createRawTexture(null, 4, 2, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const full = new Uint8Array(4 * 2 * 4);

            engine.updateTextureData(texture, full, 0, 0, 4, 2);
            texture._rebuild();
            engine.updateTextureData(texture, full, 0, 0, 4, 2);

            expect(nativeEngine.loadRawTexture).toHaveBeenCalledTimes(2);
            expect(nativeEngine.updateTextureData).not.toHaveBeenCalled();
        });

        it("supports complete updates when the native runtime has no updateTextureData", () => {
            const { engine, nativeEngine } = createEngine();
            delete nativeEngine.updateTextureData;
            const texture = engine.createRawTexture(null, 4, 2, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const full = new Uint8Array(4 * 2 * 4);

            expect(() => engine.updateTextureData(texture, full, 0, 0, 4, 2)).not.toThrow();
            expect(() => engine.updateTextureData(texture, new Uint8Array(4 * 4), 0, 1, 4, 1)).toThrow("updateTextureData not implemented.");
            expect(nativeEngine.loadRawTexture).toHaveBeenCalledOnce();
        });

        const mockKtx2MipChain = () => {
            const useFallbackTexture = EngineStore.UseFallbackTexture;
            EngineStore.UseFallbackTexture = false;
            onTestFinished(() => {
                EngineStore.UseFallbackTexture = useFallbackTexture;
            });
            const workerPool = KhronosTextureContainer2.WorkerPool;
            KhronosTextureContainer2.WorkerPool = {} as any;
            onTestFinished(() => {
                KhronosTextureContainer2.WorkerPool = workerPool;
            });
            vi.spyOn(KhronosTextureContainer2.prototype as any, "_decodeAsync").mockResolvedValue({
                width: 4,
                height: 4,
                transcodedFormat: 0x8058,
                mipmaps: [4, 2, 1].map((size, lod) => ({ data: new Uint8Array(size * size * 4), width: size, height: size, layerIndex: 0, lod })),
                layerCount: 1,
                isInGammaSpace: false,
                hasAlpha: true,
                transcoderName: "mock",
            });
            vi.spyOn(AbstractEngine, "GetCompatibleTextureLoader").mockResolvedValue(new _KTXTextureLoader());
            return new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
        };

        it("keeps decoded multi-mip textures at their level-zero dimensions", async () => {
            const { engine, nativeEngine } = createEngine();
            const ktx2Data = mockKtx2MipChain();

            const texture = engine.createTexture("texture.ktx2", false, false, null, undefined, null, null, ktx2Data);
            await flushAsync();

            expect([texture.width, texture.height, texture.baseWidth, texture.baseHeight]).toEqual([4, 4, 4, 4]);
            expect(nativeEngine.loadRawTexture.mock.calls.map((call: unknown[]) => call.slice(2, 4))).toEqual([[4, 4]]);
            expect(nativeEngine.updateTextureData.mock.calls.map((call: unknown[]) => call.slice(4, 8))).toEqual([
                [2, 2, 0, 1],
                [1, 1, 0, 2],
            ]);
            expect(texture.isReady).toBe(true);
        });

        it.each(["texture.ktx2?v=2", "texture.ktx2?v=1.2", "getTexture.php?file=texture.ktx2"])("loads %s with the KTX loader", async (url) => {
            const { engine, nativeEngine } = createEngine();
            const ktx2Data = mockKtx2MipChain();

            const texture = engine.createTexture(url, false, false, null, undefined, null, null, ktx2Data);
            await flushAsync();

            expect(AbstractEngine.GetCompatibleTextureLoader).toHaveBeenCalledWith(".ktx2", undefined);
            expect(nativeEngine.loadRawTexture).toHaveBeenCalledOnce();
            expect(texture.isReady).toBe(true);
        });

        it("keeps the KTX loader picked by the mime type when the path ends in another loader extension", async () => {
            const { engine, nativeEngine } = createEngine();
            const ktx2Data = mockKtx2MipChain();

            const texture = engine.createTexture("lighting.ies?format=ktx2&v=1.2", false, false, null, undefined, null, null, ktx2Data, null, null, null, "image/ktx2");
            await flushAsync();

            // the .ies loader is not used for KTX2 bytes
            expect(AbstractEngine.GetCompatibleTextureLoader).toHaveBeenCalledWith(".2", "image/ktx2");
            expect(nativeEngine.loadRawTexture).toHaveBeenCalledOnce();
            expect(texture.isReady).toBe(true);
        });

        it("fails decoded multi-mip loads on runtimes without per-mip uploads", async () => {
            const { engine, nativeEngine } = createEngine();
            delete nativeEngine.updateTextureData;
            vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const ktx2Data = mockKtx2MipChain();
            const pending = new Set<InternalTexture>();
            const scene = {
                addPendingData: (texture: InternalTexture) => pending.add(texture),
                removePendingData: (texture: InternalTexture) => pending.delete(texture),
            };
            const onError = vi.fn();

            const texture = engine.createTexture("texture.ktx2", false, false, scene as any, undefined, null, onError, ktx2Data);
            await flushAsync();

            expect(texture.isReady).toBe(false);
            expect(texture._loadError?.message).toContain("TextureLoader failed to load data");
            expect(onError).toHaveBeenCalled();
            expect(pending.has(texture)).toBe(false);
        });

        it("removes rejected loader textures from pending data without an error callback", async () => {
            const { engine } = createEngine();
            const useFallbackTexture = EngineStore.UseFallbackTexture;
            EngineStore.UseFallbackTexture = false;
            onTestFinished(() => {
                EngineStore.UseFallbackTexture = useFallbackTexture;
            });
            const pending = new Set<InternalTexture>();
            const removePendingData = vi.fn((texture: InternalTexture) => pending.delete(texture));
            const scene = {
                addPendingData: (texture: InternalTexture) => pending.add(texture),
                removePendingData,
            };

            const texture = engine.createTexture("profile.ies", true, false, scene as any, undefined, null, null, "not a buffer" as any);

            expect(pending.has(texture)).toBe(false);
            expect(removePendingData).toHaveBeenCalledWith(texture);
            expect(texture._loadError?.message).toContain("only ArrayBuffer or ArrayBufferView is supported");
        });

        it("leaves a loader texture unready when its GPU upload throws", async () => {
            const { engine } = createEngine();
            const useFallbackTexture = EngineStore.UseFallbackTexture;
            EngineStore.UseFallbackTexture = false;
            onTestFinished(() => {
                EngineStore.UseFallbackTexture = useFallbackTexture;
            });
            const uploadError = new Error("upload failed");
            const loader = {
                loadData: (
                    _data: ArrayBufferView,
                    _texture: InternalTexture,
                    callback: (width: number, height: number, loadMipmap: boolean, isCompressed: boolean, done: () => void) => void
                ) =>
                    callback(4, 4, false, false, () => {
                        throw uploadError;
                    }),
            };
            vi.spyOn(AbstractEngine, "GetCompatibleTextureLoader").mockResolvedValue(loader as any);
            const pending = new Set<InternalTexture>();
            const scene = {
                addPendingData: (texture: InternalTexture) => pending.add(texture),
                removePendingData: (texture: InternalTexture) => pending.delete(texture),
            };

            const texture = engine.createTexture("texture.ktx2", true, false, scene as any, undefined, null, null, new Uint8Array(4));
            await flushAsync();

            expect(texture.isReady).toBe(false);
            expect(texture._loadError?.exception).toBe(uploadError);
            expect(pending.has(texture)).toBe(false);
        });

        it("leaves a multi-mip loader texture unready when a later mip upload fails", async () => {
            const { engine, nativeEngine } = createEngine();
            const useFallbackTexture = EngineStore.UseFallbackTexture;
            EngineStore.UseFallbackTexture = false;
            onTestFinished(() => {
                EngineStore.UseFallbackTexture = useFallbackTexture;
            });
            const uploadError = new Error("later mip upload failed");
            nativeEngine.updateTextureData.mockImplementationOnce(() => {
                throw uploadError;
            });
            const loader = {
                loadData: (
                    _data: ArrayBufferView,
                    texture: InternalTexture,
                    callback: (width: number, height: number, loadMipmap: boolean, isCompressed: boolean, done: () => void, loadFailed?: boolean) => void
                ) => {
                    texture.format = Constants.TEXTUREFORMAT_RGBA;
                    texture.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
                    texture.width = texture.height = 4;
                    engine._uploadDataToTextureDirectly(texture, new Uint8Array(4 * 4 * 4), 0, 0);
                    try {
                        texture.width = texture.height = 2;
                        engine._uploadDataToTextureDirectly(texture, new Uint8Array(2 * 2 * 4), 0, 1);
                    } catch {
                        callback(4, 4, true, false, () => {}, true);
                    }
                },
            };
            vi.spyOn(AbstractEngine, "GetCompatibleTextureLoader").mockResolvedValue(loader as any);

            const texture = engine.createTexture("texture.ktx2", false, false, null, undefined, null, null, new Uint8Array(4));
            await flushAsync();

            expect(nativeEngine.loadRawTexture).toHaveBeenCalledTimes(1);
            expect(texture.isReady).toBe(false);
            expect(texture._loadError?.message).toContain("TextureLoader failed to load data");
        });

        it("passes the reason a loader gives for a failed load to onError", async () => {
            const { engine } = createEngine();
            const useFallbackTexture = EngineStore.UseFallbackTexture;
            EngineStore.UseFallbackTexture = false;
            onTestFinished(() => {
                EngineStore.UseFallbackTexture = useFallbackTexture;
            });
            const loadError = new Error("the format is not supported");
            const loader = {
                loadData: (_data: ArrayBufferView, _texture: InternalTexture, callback: (...args: any[]) => void) => callback(0, 0, false, false, () => {}, true, loadError),
            };
            vi.spyOn(AbstractEngine, "GetCompatibleTextureLoader").mockResolvedValue(loader as any);
            const onError = vi.fn();

            engine.createTexture("texture.ktx2", false, false, null, undefined, null, onError, new Uint8Array(4));
            await flushAsync();

            expect(onError).toHaveBeenCalledExactlyOnceWith("TextureLoader failed to load data: the format is not supported", loadError);
        });

        it("names the url and passes the exception when the file request of an image fails", async () => {
            const { engine } = createEngine();
            const useFallbackTexture = EngineStore.UseFallbackTexture;
            EngineStore.UseFallbackTexture = false;
            onTestFinished(() => {
                EngineStore.UseFallbackTexture = useFallbackTexture;
            });
            const requestError = new Error("the request failed");
            vi.spyOn(AbstractEngine, "GetCompatibleTextureLoader").mockReturnValue(null);
            vi.spyOn(engine, "_loadFile").mockImplementation((_url, _onSuccess, _onProgress, _offlineProvider, _useArrayBuffer, onError) => {
                onError?.(undefined, requestError);
                return {} as any;
            });
            const onError = vi.fn();

            engine.createTexture("texture.png", false, false, null, undefined, null, onError);
            await flushAsync();

            expect(onError).toHaveBeenCalledExactlyOnceWith("Unable to load texture.png", requestError);
        });

        it("keeps one URL raw-cube cache entry through rebuild and removes it on disposal", async () => {
            RegisterEnginesExtensionsEngineRawTexture();
            const { engine } = createEngine();
            const faces = Array.from({ length: 6 }, () => new Uint8Array(4 * 4 * 4));

            const texture = engine.createRawCubeTextureFromUrl(
                "environment.hdr",
                null,
                4,
                Constants.TEXTUREFORMAT_RGBA,
                Constants.TEXTURETYPE_UNSIGNED_BYTE,
                true,
                () => faces,
                null,
                null,
                null
            );
            await flushAsync();
            const cache = (engine as any)._internalTexturesCache as InternalTexture[];
            expect(cache.filter((entry) => entry === texture)).toHaveLength(1);

            texture._rebuild();
            expect(cache.filter((entry) => entry === texture)).toHaveLength(1);

            texture.dispose();
            expect(cache).not.toContain(texture);
        });

        it("reuses one fullscreen viewport for forced fullscreen binds", () => {
            const { engine, setViewport } = createEngine();
            const rtWrapper = engine.createRenderTargetTexture({ width: 64, height: 64 }, {});

            engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, true);
            engine.bindFramebuffer(rtWrapper, undefined, undefined, undefined, true);

            expect(setViewport.mock.calls[0][0]).toBe(setViewport.mock.calls[1][0]);
            expect(setViewport.mock.calls[0][0]).toEqual({ x: 0, y: 0, width: 1, height: 1 });
        });
    });
    // The native side sets the viewport from fractions of the bound framebuffer (COMMAND_SETVIEWPORT), and gives the shaders their fragment
    // coordinates from the bottom of the whole framebuffer, as WebGL does (render target transform). What is indexed by the position of a
    // fragment relative to the viewport (the tiles of clustered lights, which cover the viewport of the camera) reads the viewport in fragment
    // coordinates: with two cameras side by side, each has its own origin and size, not the whole framebuffer.
    describe("viewport in fragment coordinates", () => {
        beforeEach(() => {
            vi.stubGlobal("_native", { Engine: new Proxy({}, { get: (_target, name) => String(name) }) });
        });

        afterEach(() => {
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
        });

        const createEngine = () => {
            const commands: unknown[][] = [];
            let currentCommand: unknown[] = [];
            const engine = Object.assign(Object.create(ThinNativeEngine.prototype), {
                _engine: { getRenderWidth: () => 800, getRenderHeight: () => 600 },
                _currentRenderTarget: null,
                // the fields an engine initializes when constructed
                _viewportCached: { x: 0, y: 0, z: 0, w: 0 },
                _fragmentViewport: { x: 0, y: 0, width: 0, height: 0 },
                _commandBufferEncoder: {
                    startEncodingCommand: (command: unknown) => {
                        currentCommand = [command];
                    },
                    encodeCommandArgAsFloat32: (arg: unknown) => currentCommand.push(arg),
                    finishEncodingCommand: () => commands.push(currentCommand),
                },
            }) as ThinNativeEngine;
            return { engine, commands };
        };

        it("is the whole framebuffer until a viewport is set", () => {
            const { engine } = createEngine();
            expect({ ...engine._getViewportInFragmentCoordinates() }).toEqual({ x: 0, y: 0, width: 800, height: 600 });
        });

        it.each([
            ["the left half", { x: 0, y: 0, width: 0.5, height: 1 }, { x: 0, y: 0, width: 400, height: 600 }],
            ["the right half", { x: 0.5, y: 0, width: 0.5, height: 1 }, { x: 400, y: 0, width: 400, height: 600 }],
            ["the top half (from the bottom, as WebGL)", { x: 0, y: 0.5, width: 1, height: 0.5 }, { x: 0, y: 300, width: 800, height: 300 }],
            ["the whole framebuffer", { x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: 800, height: 600 }],
        ])("is the viewport in pixels of the canvas for %s, and still sends the fractions to the native side", (_name, viewport, expected) => {
            const { engine, commands } = createEngine();

            engine.setViewport(viewport);

            expect({ ...engine._getViewportInFragmentCoordinates() }).toEqual(expected);
            expect(commands).toEqual([["COMMAND_SETVIEWPORT", viewport.x, viewport.y, viewport.width, viewport.height]]);
        });

        it("is in pixels of the bound render target, and follows the viewports of the cameras rendered one after the other", () => {
            const { engine } = createEngine();
            (engine as any)._currentRenderTarget = { width: 256, height: 128 };

            engine.setViewport({ x: 0.5, y: 0, width: 0.5, height: 1 });
            expect({ ...engine._getViewportInFragmentCoordinates() }).toEqual({ x: 128, y: 0, width: 128, height: 128 });

            (engine as any)._currentRenderTarget = null;
            engine.setViewport({ x: 0, y: 0, width: 0.5, height: 1 });
            expect({ ...engine._getViewportInFragmentCoordinates() }).toEqual({ x: 0, y: 0, width: 400, height: 600 });
            engine.setViewport({ x: 0.5, y: 0, width: 0.5, height: 1 });
            expect({ ...engine._getViewportInFragmentCoordinates() }).toEqual({ x: 400, y: 0, width: 400, height: 600 });
        });
    });
});
