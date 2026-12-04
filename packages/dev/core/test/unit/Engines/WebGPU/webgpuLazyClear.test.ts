import { afterEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { EngineStore } from "core/Engines/engineStore";
import { type RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { WebGPURenderTargetWrapper } from "core/Engines/WebGPU/webgpuRenderTargetWrapper";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUMaterialContext } from "core/Engines/WebGPU/webgpuMaterialContext";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Color4 } from "core/Maths/math.color";

import "core/Engines/AbstractEngine/abstractEngine.lazyClear";
import "core/Engines/AbstractEngine/abstractEngine.states";
import "core/Engines/WebGPU/Extensions/engine.query";
import "core/Engines/WebGPU/Extensions/engine.readTexture";

/**
 * The WebGPU engine, with its own code for the clears, the render passes and the render target bindings, on a command encoder
 * that keeps what each texture holds: a render pass that starts with a clear leaves in the attachments it clears only that
 * clear, and a draw adds itself to the attachments of its render pass. The lazy clear must leave in every texture what a clear
 * issued at once leaves, show to every read what it would have shown, and leave the state of the engine as it would be.
 */
interface IBuffers {
    color: string[];
    depth: string[];
    stencil: string[];
}

interface IContext {
    engine: WebGPUEngine;
    a: RenderTargetWrapper;
    b: RenderTargetWrapper;
    /** A render target with two layers */
    layers: RenderTargetWrapper;
    /** A render target without a stencil buffer */
    depthOnly: RenderTargetWrapper;
    /** A render target with mipmaps */
    mipmapped: RenderTargetWrapper;
    /** A multisampled render target, whose render passes resolve its colors */
    multisampled: RenderTargetWrapper;
    /** A render target whose textures wrap the GPU textures of a (another wrapper of the same textures) */
    alias: RenderTargetWrapper;
    contents: Record<string, IBuffers>;
    reads: string[];
    /** The render passes, in order: their target, what they clear when they start, and what they draw */
    passes: string[];
    clearLazily: (color?: Color4 | null, depth?: boolean, stencil?: boolean) => void;
    draw: (what?: string) => void;
    sample: (target: RenderTargetWrapper) => void;
    /** Gives the current effect a material context that keeps the texture of a target, as a material does from one draw to the next */
    keepInMaterial: (target: RenderTargetWrapper) => void;
    /** Draws with the material context of keepInMaterial, without setting its texture again */
    drawWithMaterial: () => void;
    /** What a draw issued now would be issued with */
    state: () => string;
}

const Blue = new Color4(0, 0, 1, 1);
const Red = new Color4(1, 0, 0, 1);

function CreateContext(lazy: boolean, options: { useReverseDepthBuffer?: boolean } = {}): IContext {
    vi.stubGlobal("navigator", { userAgent: "", gpu: { getPreferredCanvasFormat: () => "bgra8unorm" } });
    const canvas = { width: 64, height: 64, clientWidth: 64, clientHeight: 64, style: {}, addEventListener: () => {}, removeEventListener: () => {}, setAttribute: () => {} };
    const engine = new WebGPUEngine(canvas as unknown as HTMLCanvasElement, { antialias: false, ...options });
    const internals = engine as any;
    engine.lazyClear = lazy;
    // the canvas too: what follows does not read it without the engine (see lazyCanvasClear)
    engine.lazyCanvasClear = lazy;

    const contents: Record<string, IBuffers> = {};
    const reads: string[] = [];
    const passes: string[] = [];
    // what each texture view holds: a color, or a depth and a stencil
    const buffers = (name: string): IBuffers => (contents[name] ||= { color: [], depth: [], stencil: [] });
    let sampled: string | null = null;
    let currentPass: {
        index: number;
        color: string | null;
        depth: string | null;
        depthReadOnly: boolean;
        stencilReadOnly: boolean;
        resolves: boolean;
        draws: string[];
        state: string;
    } | null = null;

    const viewName = (view: { name: string } | undefined | null): string | null => (view ? view.name : null);
    const describe = () => {
        if (currentPass) {
            passes[currentPass.index] = `${currentPass.state}${currentPass.draws.length ? `: ${currentPass.draws.join(", ")}` : ""}`;
        }
    };

    // The GPU: a render pass clears or loads its attachments when it begins
    internals._renderEncoder = {
        beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
            const color = (descriptor.colorAttachments as GPURenderPassColorAttachment[])[0];
            const depthStencil = descriptor.depthStencilAttachment;
            const colorName = viewName(color?.view as any);
            const depthName = viewName(depthStencil?.view as any);
            if (currentPass) {
                // the command encoder is locked while a render pass is open (WebGPU, GPUCommandEncoder.beginRenderPass)
                reads.push(`error: a render pass of ${colorName} begins while the one of ${currentPass.color} is open`);
            }
            const clears: string[] = [];
            if (color && color.loadOp === "clear") {
                const value = color.clearValue as { r: number; g: number; b: number; a: number };
                buffers(colorName!).color = [`cleared to ${[value.r, value.g, value.b, value.a].join(",")}`];
                clears.push("color");
            }
            if (depthStencil && depthStencil.depthLoadOp === "clear") {
                buffers(depthName!).depth = [`cleared to ${depthStencil.depthClearValue}`];
                clears.push("depth");
            }
            if (depthStencil && depthStencil.stencilLoadOp === "clear") {
                buffers(depthName!).stencil = [`cleared to ${depthStencil.stencilClearValue}`];
                clears.push("stencil");
            }
            currentPass = {
                index: passes.length,
                color: colorName,
                depth: depthName,
                // a read-only aspect is neither loaded nor cleared, and is not written by the draws (WebGPU, GPURenderPassDepthStencilAttachment)
                depthReadOnly: !!depthStencil?.depthReadOnly,
                stencilReadOnly: !!depthStencil?.stencilReadOnly,
                // the multisampled color is resolved into the resolve target when the render pass ends
                resolves: !!color?.resolveTarget,
                draws: [],
                state: `${colorName}${clears.length ? ` (clears ${clears.join(" ")})` : ""}`,
            };
            passes.push("");
            describe();
            const pass = currentPass;
            // an occlusion query is begun and ended in the same render pass
            let queryOpen = false;
            return {
                label: descriptor.label,
                beginOcclusionQuery: () => {
                    queryOpen = true;
                },
                endOcclusionQuery: () => {
                    if (!queryOpen) {
                        reads.push("error: an occlusion query is ended in a render pass that did not begin it");
                    }
                    queryOpen = false;
                },
                draw: (what: string) => {
                    const sampling = sampled ? ` sampling ${sampled}=${JSON.stringify(contents[sampled] ?? null)}` : "";
                    const drawn = `draw ${what}${sampling}`;
                    buffers(pass.color!).color.push(drawn);
                    if (pass.depth) {
                        if (!pass.depthReadOnly) {
                            buffers(pass.depth).depth.push(drawn);
                        }
                        if (!pass.stencilReadOnly) {
                            buffers(pass.depth).stencil.push(drawn);
                        }
                    }
                    pass.draws.push(what);
                    describe();
                },
                end: () => {
                    if (queryOpen) {
                        reads.push("error: a render pass ends with an open occlusion query");
                    }
                    if (pass.resolves) {
                        buffers(`${pass.color} resolved`).color = [...buffers(pass.color!).color];
                    }
                    currentPass = null;
                },
                executeBundles: () => {},
                setViewport: () => {},
                setScissorRect: () => {},
                setStencilReference: () => {},
                setBlendConstant: () => {},
            };
        },
        finish: () => ({}),
    };
    internals._uploadEncoder = { finish: () => ({}) };
    // What the commands submitted until now wrote: a read back is submitted on its own, after them and before the commands encoded
    // since. What the canvas holds when the frame's commands are submitted is what is presented.
    let submitted: Record<string, IBuffers> = {};
    internals._device = {
        queue: {
            submit: () => {
                submitted = JSON.parse(JSON.stringify(contents));
                reads.push(`submitted: ${JSON.stringify(contents["canvas"] ?? null)}`);
            },
        },
        createCommandEncoder: () => internals._renderEncoder,
    };
    internals._cacheTextureViews = {
        getView: (texture: { name: string }, descriptor: GPUTextureViewDescriptor) => ({
            name: descriptor.baseArrayLayer ? `${texture.name} layer ${descriptor.baseArrayLayer}` : texture.name,
        }),
    };
    internals._timestampQuery = { startPass: () => {}, endPass: () => {}, startFrame: () => {}, endFrame: () => {} };
    internals._bundleList = { run: () => {}, reset: () => {} };
    internals._snapshotRendering = { enabled: false, record: false, play: false, mode: 0, endRenderPass: () => false, handleRenderPassRestart: () => {}, endFrame: () => {} };
    internals._cacheRenderPipeline = new Proxy({}, { get: () => () => {} });
    internals._cacheBindGroups = { endFrame: () => {} };
    internals._bufferManager = { destroyDeferredBuffers: () => {} };
    internals._textureHelper = {
        readPixels: (texture: { name: string }) => {
            reads.push(`${texture.name}: ${JSON.stringify(contents[texture.name] ?? null)}, submitted: ${JSON.stringify(submitted[texture.name] ?? null)}`);
            return Promise.resolve(new Uint8Array(4));
        },
        // The depth resolve is a render pass of its own on the command encoder: it samples the multisampled depth texture and writes
        // its single-sampled resolve target, and nothing else. A resolve target with a color format is a color texture, which another
        // render target can attach.
        resolveMSAADepthTexture: (msaaTexture: { name: string }, outputTexture: { name: string; format?: string }) => {
            if (currentPass) {
                reads.push(`error: the depth resolve of ${outputTexture.name} begins while the render pass of ${currentPass.color} is open`);
            }
            passes.push(`${outputTexture.name} (depth resolve)`);
            const depth = buffers(msaaTexture.name).depth;
            if (outputTexture.format && !outputTexture.format.startsWith("depth")) {
                buffers(outputTexture.name).color = [`resolved depth ${depth.join(", ")}`];
            } else {
                buffers(`${outputTexture.name} resolved`).depth = [...depth];
            }
        },
        destroyDeferredTextures: () => {},
        setCommandEncoder: () => {},
        releaseTexture: () => {},
    };
    internals._isStencilEnable = true;
    internals._occlusionQuery = { canBeginQuery: () => true, hasQueries: false };

    // The swap chain and its depth texture, as _initializeMainAttachments sets them up
    const swapChain = { name: "canvas", format: "bgra8unorm", createView: () => ({ name: "canvas" }) };
    internals._context = { getCurrentTexture: () => swapChain };
    // the main attachments are created for the size the canvas has when the engine is resized (initAsync is not run)
    internals._mainTextureExtends = { width: canvas.width, height: canvas.height, depthOrArrayLayers: 1 };
    internals._mainRenderPassWrapper.colorAttachmentGPUTextures = [{ set: () => {}, format: "bgra8unorm", underlyingResource: swapChain }];
    internals._mainRenderPassWrapper.depthTextureFormat = "depth24plus-stencil8";
    internals._mainRenderPassWrapper.renderPassDescriptor = {
        label: "MainRenderPass",
        colorAttachments: [{ view: undefined, loadOp: "load", storeOp: "store" }],
        depthStencilAttachment: { view: { name: "canvas" }, depthLoadOp: "load", depthStoreOp: "store", stencilLoadOp: "load", stencilStoreOp: "store" },
    };

    const createTexture = (name: string, format: number, hardwareFormat: string, layers = 1): InternalTexture => {
        const texture = new InternalTexture(engine, format === Constants.TEXTUREFORMAT_RGBA ? InternalTextureSource.RenderTarget : InternalTextureSource.DepthStencil, true);
        texture.width = texture.height = 16;
        texture.depth = layers;
        texture.is2DArray = layers > 1;
        texture.format = format;
        texture.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
        texture.isReady = true;
        // the multisampled texture of a texture is drawn into, and resolved into it, as one
        texture._hardwareTexture = {
            underlyingResource: { name, format: hardwareFormat },
            format: hardwareFormat,
            getMSAATexture: () => ({ name, format: hardwareFormat }),
            release: () => {},
            reset: () => {},
        } as any;
        return texture;
    };
    const createTarget = (name: string, layers = 1, depthFormat = Constants.TEXTUREFORMAT_DEPTH24_STENCIL8, generateMipMaps = false): RenderTargetWrapper => {
        const target = new WebGPURenderTargetWrapper(false, false, layers > 1 ? { width: 16, height: 16, layers } : { width: 16, height: 16 }, engine, name);
        const texture = createTexture(name, Constants.TEXTUREFORMAT_RGBA, "rgba8unorm", layers);
        texture.generateMipMaps = generateMipMaps;
        target.setTextures(texture);
        target._depthStencilTexture = createTexture(name, depthFormat, depthFormat === Constants.TEXTUREFORMAT_DEPTH24_STENCIL8 ? "depth24plus-stencil8" : "depth32float", layers);
        target._depthStencilTextureWithStencil = depthFormat === Constants.TEXTUREFORMAT_DEPTH24_STENCIL8;
        return target;
    };
    const a = createTarget("a");
    const b = createTarget("b");
    const layers = createTarget("layers", 2);
    const depthOnly = createTarget("depthOnly", 1, Constants.TEXTUREFORMAT_DEPTH32_FLOAT);
    const mipmapped = createTarget("mipmapped", 1, Constants.TEXTUREFORMAT_DEPTH24_STENCIL8, true);
    const multisampled = createTarget("multisampled");
    multisampled._samples = 4;
    // other InternalTextures, which wrap the GPU textures of a
    const alias = new WebGPURenderTargetWrapper(false, false, { width: 16, height: 16 }, engine, "alias");
    const wrap = (texture: InternalTexture): InternalTexture => {
        const wrapper = new InternalTexture(engine, InternalTextureSource.External, true);
        wrapper.width = wrapper.height = 16;
        wrapper.format = texture.format;
        wrapper.type = texture.type;
        wrapper.isReady = true;
        wrapper._hardwareTexture = { ...texture._hardwareTexture! } as any;
        return wrapper;
    };
    alias.setTextures(wrap(a.texture!));
    alias._depthStencilTexture = wrap(a._depthStencilTexture!);
    alias._depthStencilTextureWithStencil = true;
    // the mipmaps of a render target are generated from what it holds
    internals._generateMipmaps = function (this: WebGPUEngine, texture: InternalTexture) {
        if (this._lazyClearPending) {
            this._flushLazyClearOfTexture(texture);
        }
        this._endCurrentRenderPass();
        const name = (texture._hardwareTexture!.underlyingResource as { name: string }).name;
        reads.push(`mipmaps of ${name}: ${JSON.stringify(contents[name] ?? null)}`);
    };
    // a clear with a scissor is drawn in the render pass
    internals._clearFullQuad = function (this: WebGPUEngine) {
        (this._getCurrentRenderPass() as any).draw("clear quad");
    };
    internals._applyScissor = () => {};

    // as WebGPUEngine._draw: the render pass of the draw is requested, then the draw is encoded in it
    const draw = (what = "mesh") => {
        (internals._getRenderPassForDraw() as any).draw(what);
    };
    let materialTexture: string | null = null;

    return {
        engine,
        a,
        b,
        layers,
        depthOnly,
        mipmapped,
        multisampled,
        alias,
        contents,
        reads,
        passes,
        clearLazily: (color = Blue, depth = true, stencil = true) => {
            engine._deferClears = true;
            engine.clear(color, true, depth, stencil);
            engine._deferClears = false;
        },
        draw,
        sample: (target) => {
            engine._bindTexture(0, target.texture, "sampler");
            sampled = (target.texture!._hardwareTexture!.underlyingResource as { name: string }).name;
            draw("sampler");
            sampled = null;
        },
        keepInMaterial: (target) => {
            const materialContext = new WebGPUMaterialContext();
            materialContext.setTexture("sampler", target.texture);
            internals._currentEffect = { _pipelineContext: { shaderProcessingContext: { textureNames: ["sampler"] } } };
            internals._currentMaterialContext = materialContext;
            materialTexture = (target.texture!._hardwareTexture!.underlyingResource as { name: string }).name;
        },
        drawWithMaterial: () => {
            sampled = materialTexture;
            draw("material");
            sampled = null;
        },
        state: () =>
            `depth function ${internals._depthCullingState.depthFunc}, stencil ${internals._stencilStateComposer.enabled}, stencil clear value ${internals._clearStencilValue}`,
    };
}

type Step = (context: IContext) => void;

const Scenarios: { [name: string]: { target?: "a" | "layers" | "depthOnly" | "mipmapped" | "multisampled"; steps: Step[]; reverseDepth?: boolean } } = {
    "draws at once": { steps: [(c) => c.clearLazily(), (c) => c.draw()] },
    "draws nothing": { steps: [(c) => c.clearLazily()] },
    "renders another target first": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.engine.unBindFramebuffer(c.b), (c) => c.draw()],
    },
    "renders another target first, into a render target": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.engine.bindFramebuffer(c.a), (c) => c.draw()],
    },
    "renders another target and never comes back": { target: "a", steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b")] },
    "is drawn into before it is cleared": { steps: [(c) => c.draw("first"), (c) => c.clearLazily(null, true, true), (c) => c.draw()] },
    "is drawn into, then renders another target before it is cleared": {
        steps: [
            (c) => c.draw("first"),
            (c) => c.clearLazily(null, true, true),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.unBindFramebuffer(c.b),
            (c) => c.draw(),
        ],
    },
    "sets a depth function before its first draw": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.setDepthFunction(Constants.ALWAYS), (c) => c.draw()],
    },
    "sets a depth function before its first draw, with a reversed depth buffer": {
        reverseDepth: true,
        steps: [(c) => c.clearLazily(), (c) => c.engine.setDepthFunction(Constants.ALWAYS), (c) => c.draw()],
    },
    "renders another target first, with a reversed depth buffer": {
        reverseDepth: true,
        steps: [
            (c) => c.engine.setDepthFunction(Constants.ALWAYS),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.unBindFramebuffer(c.b),
            (c) => c.draw(),
        ],
    },
    "is cleared, and the state of the engine is read at once": {
        steps: [(c) => c.clearLazily(), (c) => c.reads.push(c.state())],
    },
    "is cleared with a reversed depth buffer, and the state of the engine is read at once": {
        reverseDepth: true,
        steps: [(c) => c.engine.setDepthFunction(Constants.ALWAYS), (c) => c.clearLazily(), (c) => c.reads.push(c.state())],
    },
    "has no stencil, and the state of the engine is read at once": {
        target: "depthOnly",
        steps: [(c) => ((c.engine as any)._stencilStateComposer.enabled = true), (c) => c.clearLazily(), (c) => c.reads.push(c.state())],
    },
    "is cleared with a stencil value, and the state of the engine is read at once": {
        steps: [
            (c) => {
                c.engine._deferClears = true;
                c.engine.clear(Blue, true, true, true, 3);
                c.engine._deferClears = false;
            },
            (c) => c.reads.push(c.state()),
        ],
    },
    "is cleared with a stencil value, and another target is cleared with another one first": {
        steps: [
            (c) => {
                c.engine._deferClears = true;
                c.engine.clear(Blue, true, true, true, 3);
                c.engine._deferClears = false;
            },
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine.clear(Red, true, true, true, 0),
            (c) => c.engine.unBindFramebuffer(c.b),
            (c) => c.draw(),
        ],
    },
    "has no stencil, and the stencil is enabled before its first draw": {
        target: "depthOnly",
        steps: [
            (c) => ((c.engine as any)._stencilStateComposer.enabled = true),
            (c) => c.clearLazily(),
            (c) => ((c.engine as any)._stencilStateComposer.enabled = true),
            (c) => c.draw(),
        ],
    },
    "enables the scissor before its first draw": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.enableScissor(0, 0, 8, 8), (c) => c.draw(), (c) => c.engine.disableScissor()],
    },
    "clears with the scissor, then disables it": {
        steps: [(c) => c.draw("before"), (c) => c.engine.enableScissor(0, 0, 8, 8), (c) => c.clearLazily(), (c) => c.engine.disableScissor(), (c) => c.draw()],
    },
    "clears again": { steps: [(c) => c.clearLazily(), (c) => c.engine.clear(Red, true, false, false), (c) => c.draw()] },
    "clears another target": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine.clear(Red, true, true, true),
            (c) => c.engine.unBindFramebuffer(c.b),
            (c) => c.draw(),
        ],
    },
    "is cleared by its scene and then by its camera": { steps: [(c) => c.clearLazily(), (c) => c.clearLazily(null, true, true), (c) => c.draw()] },
    "is cleared twice, with other colors": { steps: [(c) => c.clearLazily(), (c) => c.clearLazily(Red, false, false), (c) => c.draw()] },
    "is cleared twice, with other stencil values": {
        steps: [
            (c) => c.clearLazily(),
            (c) => {
                c.engine._deferClears = true;
                c.engine.clear(null, false, false, true, 3);
                c.engine._deferClears = false;
            },
            (c) => c.draw(),
        ],
    },
    "is cleared twice, once after another target rendered": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.unBindFramebuffer(c.b),
            (c) => c.clearLazily(null, true, true),
            (c) => c.draw(),
        ],
    },
    "is read back": { steps: [(c) => c.clearLazily(), (c) => void c.engine.readPixels(0, 0, 1, 1, true, false), (c) => c.draw()] },
    "is read back, as a render target": { target: "a", steps: [(c) => c.clearLazily(), (c) => void c.engine.readPixels(0, 0, 1, 1, true, false), (c) => c.draw()] },
    "is read back while another target is bound": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => void c.engine._readTexturePixels(c.a.texture!, 1, 1, -1, 0, null, false), (c) => c.draw("b")],
    },
    "is sampled by another target": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.sample(c.a), (c) => c.engine.bindFramebuffer(c.a), (c) => c.draw()],
    },
    "is sampled by the canvas": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.unBindFramebuffer(c.a),
            (c) => c.draw("canvas"),
            (c) => c.sample(c.a),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is the canvas, and a render target samples another one meanwhile": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.sample(c.a), (c) => c.engine.unBindFramebuffer(c.b), (c) => c.draw()],
    },
    "is bound with another layer": {
        target: "layers",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.layers, 0, undefined, undefined, false, 0, 1),
            (c) => c.draw("layer 1"),
            (c) => c.engine.bindFramebuffer(c.layers, 0, undefined, undefined, false, 0, 0),
            (c) => c.draw("layer 0"),
        ],
    },
    "is a layer cleared while another target renders, then the other layer is cleared": {
        target: "layers",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.bindFramebuffer(c.layers, 0, undefined, undefined, false, 0, 1),
            (c) => c.clearLazily(Red),
            (c) => c.draw("layer 1"),
        ],
    },
    "is a layer sampled by another target": {
        steps: [
            (c) => c.engine.bindFramebuffer(c.layers, 0, undefined, undefined, false, 0, 1),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.sample(c.layers),
            (c) => c.engine.bindFramebuffer(c.layers, 0, undefined, undefined, false, 0, 1),
            (c) => c.draw("layer 1"),
        ],
    },
    "is sampled by a layer of another target": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.layers, 0, undefined, undefined, false, 0, 1),
            (c) => c.draw("layer 1"),
            (c) => c.sample(c.a),
            (c) => c.draw("layer 1 again"),
        ],
    },
    "is bound with the same layer again": {
        target: "layers",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.bindFramebuffer(c.layers, 0, undefined, undefined, false, 0, 0),
            (c) => c.draw("layer 0"),
        ],
    },
    "shares its depth texture with the target rendered first": {
        target: "a",
        steps: [
            (c) => c.a.shareDepth(c.b),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is given the depth texture of another target": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.b.shareDepth(c.a),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is disposed while another target is bound": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.a.dispose(true), (c) => c.draw("b")],
    },
    "ends its frame while another target is bound": { steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.engine.endFrame()] },
    "ends its frame at once": { steps: [(c) => c.clearLazily(), (c) => c.engine.endFrame()] },
    "is drawn into by the unbind callback of another target": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.unBindFramebuffer(c.b, false, () => c.draw("callback")),
            (c) => c.draw(),
        ],
    },
    "is drawn into by the unbind callback of a target that drew nothing": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.engine.unBindFramebuffer(c.b, false, () => c.draw("callback")), (c) => c.draw()],
    },
    "is cleared again by the unbind callback of another target": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.unBindFramebuffer(c.b, false, () => c.engine.clear(Red, true, false, false)),
            (c) => c.draw(),
        ],
    },
    "is read back by the unbind callback of another target": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.unBindFramebuffer(c.b, false, () => void c.engine.readPixels(0, 0, 1, 1, true, false)),
            (c) => c.draw(),
        ],
    },
    "is unbound with a callback that draws": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.unBindFramebuffer(c.a, false, () => c.draw("callback"))],
    },
    "is cleared by a scene while another camera's target waits for its clear": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.clearLazily(Red), (c) => c.draw("b"), (c) => c.engine.bindFramebuffer(c.a), (c) => c.draw()],
    },
    "is the canvas, cleared by a scene while a render target waits for its clear": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.unBindFramebuffer(c.a),
            (c) => c.clearLazily(Red),
            (c) => c.draw("canvas"),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is a render target, cleared by a scene while the canvas waits for its clear": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(Red),
            (c) => c.draw("a"),
            (c) => c.engine.unBindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "has mipmaps": {
        target: "mipmapped",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.engine.bindFramebuffer(c.mipmapped), (c) => c.draw()],
    },
    "has its mipmaps generated by the application": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.engine.generateMipmaps(c.a.texture!), (c) => c.draw("b")],
    },
    "restores the default framebuffer, which is bound": { steps: [(c) => c.clearLazily(), (c) => c.engine.restoreDefaultFramebuffer(), (c) => c.draw()] },
    "starts a snapshot": { steps: [(c) => c.clearLazily(), (c) => (c.engine.snapshotRendering = true), (c) => (c.engine.snapshotRendering = false), (c) => c.draw()] },
    "is read back after the application submitted the commands": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.flushFramebuffer(), (c) => void c.engine.readPixels(0, 0, 1, 1, true, false), (c) => c.draw()],
    },
    "is read back after the application submitted the commands, as a render target": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.flushFramebuffer(), (c) => void c.engine.readPixels(0, 0, 1, 1, true, false), (c) => c.draw()],
    },
    "is read back after the application submitted the commands, while another target is bound": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.flushFramebuffer(),
            (c) => void c.engine._readTexturePixels(c.a.texture!, 1, 1, -1, 0, null, false),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "has its depth read while another target renders with a reversed depth buffer": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => (c.engine.useReverseDepthBuffer = true),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => void c.engine._readTexturePixels(c.a.depthStencilTexture!, 1, 1, -1, 0, null, false),
            (c) => (c.engine.useReverseDepthBuffer = false),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "has its depth read while another target renders without the reversed depth buffer it was cleared with": {
        target: "a",
        reverseDepth: true,
        steps: [
            (c) => c.clearLazily(),
            (c) => (c.engine.useReverseDepthBuffer = false),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => void c.engine._readTexturePixels(c.a.depthStencilTexture!, 1, 1, -1, 0, null, false),
            (c) => (c.engine.useReverseDepthBuffer = true),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "reverses the depth buffer before its first draw": {
        steps: [(c) => c.clearLazily(), (c) => (c.engine.useReverseDepthBuffer = true), (c) => c.draw(), (c) => c.reads.push(c.state())],
    },
    "is cleared twice, with the depth buffer reversed in between": {
        steps: [(c) => c.clearLazily(Blue, false), (c) => (c.engine.useReverseDepthBuffer = true), (c) => c.clearLazily(null, true, true), (c) => c.draw()],
    },
    "is cleared twice, with the depth buffer reversed in between, the second time without its depth": {
        steps: [(c) => c.clearLazily(), (c) => (c.engine.useReverseDepthBuffer = true), (c) => c.clearLazily(Red, false, false), (c) => c.draw()],
    },
    "is drawn into through another wrapper of its textures": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.alias), (c) => c.draw("alias"), (c) => c.engine.bindFramebuffer(c.a), (c) => c.draw()],
    },
    "is sampled through another wrapper of its texture": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.sample(c.alias), (c) => c.engine.bindFramebuffer(c.a), (c) => c.draw()],
    },
    "gives its texture to the target rendered first, while that target is bound": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.b.setTexture(c.alias.texture!, 0, false),
            (c) => c.draw("b"),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "gives its depth texture to the target rendered first, while that target is bound": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.b.setDepthStencilTexture(c.a.depthStencilTexture, false),
            (c) => c.draw("b"),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is sampled by the occlusion query of another target": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine.beginOcclusionQuery(0, 0),
            (c) => c.draw("b"),
            (c) => c.sample(c.a),
            (c) => c.engine.endOcclusionQuery(0),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is drawn into by an occlusion query": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.beginOcclusionQuery(0, 0), (c) => c.draw("queried"), (c) => c.engine.endOcclusionQuery(0), (c) => c.draw()],
    },
    "is sampled by another target, with a material that keeps it": {
        target: "a",
        steps: [
            (c) => c.keepInMaterial(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.drawWithMaterial(),
            (c) => c.drawWithMaterial(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is sampled through another wrapper by another target, with a material that keeps it": {
        target: "a",
        steps: [
            (c) => c.keepInMaterial(c.alias),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.drawWithMaterial(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "renders another target first, with a material that keeps another texture": {
        target: "a",
        steps: [
            (c) => c.keepInMaterial(c.mipmapped),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.drawWithMaterial(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is multisampled": {
        target: "multisampled",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.engine.bindFramebuffer(c.multisampled), (c) => c.draw()],
    },
    // The flags of a render target its render passes are started with: a clear issued at once starts its render pass with the ones
    // it has then, and the draws that follow go into that render pass until a render pass ends
    "makes its depth and stencil read-only before its first draw": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => (c.a.depthReadOnly = c.a.stencilReadOnly = true), (c) => c.draw(), (c) => (c.a.depthReadOnly = c.a.stencilReadOnly = false)],
    },
    "makes its depth and stencil read-only while another target renders": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => (c.a.depthReadOnly = c.a.stencilReadOnly = true),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
            (c) => (c.a.depthReadOnly = c.a.stencilReadOnly = false),
        ],
    },
    "makes its depth read-only while another target renders, and is sampled by it": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => (c.a.depthReadOnly = true),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.sample(c.a),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
            (c) => (c.a.depthReadOnly = false),
        ],
    },
    "is cleared with its depth and stencil read-only, which are made writable while another target renders": {
        target: "a",
        steps: [
            (c) => (c.a.depthReadOnly = c.a.stencilReadOnly = true),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => (c.a.depthReadOnly = c.a.stencilReadOnly = false),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is cleared with its depth read-only, which is made writable before its first draw": {
        target: "a",
        steps: [(c) => (c.a.depthReadOnly = true), (c) => c.clearLazily(), (c) => (c.a.depthReadOnly = false), (c) => c.draw()],
    },
    "is cleared twice, with its depth made read-only in between": {
        target: "a",
        steps: [
            (c) => c.clearLazily(Blue, false, false),
            (c) => (c.a.depthReadOnly = true),
            (c) => c.clearLazily(null, true, true),
            (c) => c.draw(),
            (c) => (c.a.depthReadOnly = false),
        ],
    },
    "is multisampled, and stops resolving its colors automatically while another target renders": {
        target: "multisampled",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => (c.multisampled.disableAutomaticMSAAResolve = true),
            (c) => c.engine.bindFramebuffer(c.multisampled),
            (c) => c.draw(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => (c.multisampled.disableAutomaticMSAAResolve = false),
        ],
    },
    "is multisampled, and stops resolving its colors before its first draw": {
        target: "multisampled",
        steps: [
            (c) => c.clearLazily(),
            (c) => (c.multisampled.resolveMSAAColors = false),
            (c) => c.draw(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => (c.multisampled.resolveMSAAColors = true),
        ],
    },
    "is multisampled, and resolved by the application while another target is bound": {
        target: "multisampled",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.multisampled.resolveMSAATextures(), (c) => c.draw("b")],
    },
    // A resolve of another render target depends on the clear only through the attachments it resolves. The multisampled render
    // target is given textures that wrap the GPU textures of a (alias) before the clear is recorded.
    "wraps its color in a multisampled render target whose depth only is resolved while another target is bound": {
        target: "a",
        steps: [
            (c) => c.multisampled.setTexture(c.alias.texture!, 0, false),
            (c) => ResolveOnly(c.multisampled, { depth: true }),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.multisampled.resolveMSAATextures(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "wraps its depth in a multisampled render target whose depth only is resolved while it is bound": {
        target: "a",
        steps: [
            (c) => c.multisampled.setDepthStencilTexture(c.alias._depthStencilTexture, false),
            (c) => ResolveOnly(c.multisampled, { depth: true }),
            (c) => c.clearLazily(),
            (c) => c.multisampled.resolveMSAATextures(),
            (c) => c.draw(),
        ],
    },
    "is cleared without its depth, and wraps its depth in a multisampled render target whose depth only is resolved while another target is bound": {
        target: "a",
        steps: [
            (c) => c.multisampled.setDepthStencilTexture(c.alias._depthStencilTexture, false),
            (c) => ResolveOnly(c.multisampled, { depth: true }),
            (c) => c.clearLazily(Blue, false, false),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.multisampled.resolveMSAATextures(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "wraps its depth in a multisampled render target whose stencil only is resolved while another target is bound": {
        target: "a",
        steps: [
            (c) => c.multisampled.setDepthStencilTexture(c.alias._depthStencilTexture, false),
            (c) => ResolveOnly(c.multisampled, { stencil: true }),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.multisampled.resolveMSAATextures(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    // The depth resolve writes a single-sampled texture of its own, which a is given as its color texture: what the resolve writes
    // there comes after the clear of the color of a, and before its draw
    "is cleared without its depth, and is given as its color the resolve target of the depth of a multisampled render target resolved while another target is bound": {
        target: "a",
        steps: [
            (c) => c.multisampled.setDepthStencilTexture(DepthResolvedInto(c, "msaa depth", "depth resolve"), false),
            (c) => c.a.setTexture(ColorOver(c, c.multisampled._depthStencilTexture!), 0, false),
            (c) => ResolveOnly(c.multisampled, { depth: true }),
            (c) => c.engine.bindFramebuffer(c.multisampled),
            (c) => c.draw("multisampled"),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(Blue, false, false),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.multisampled.resolveMSAATextures(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "wraps its color in a multisampled render target whose colors only are resolved while it is bound": {
        target: "a",
        steps: [
            (c) => c.multisampled.setTexture(c.alias.texture!, 0, false),
            (c) => ResolveOnly(c.multisampled, { colors: true }),
            (c) => c.clearLazily(),
            (c) => c.multisampled.resolveMSAATextures(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
};

/**
 * A depth texture whose multisampled texture and single-sampled resolve target are two resources, as WebGPU keeps them: the resolve
 * target has a color format
 */
function DepthResolvedInto(context: IContext, msaa: string, resolved: string): InternalTexture {
    const texture = new InternalTexture(context.engine, InternalTextureSource.DepthStencil, true);
    texture.width = texture.height = 16;
    texture.format = Constants.TEXTUREFORMAT_DEPTH32_FLOAT;
    texture.isReady = true;
    texture._hardwareTexture = {
        underlyingResource: { name: resolved, format: "r32float" },
        format: "depth32float",
        getMSAATexture: () => ({ name: msaa, format: "depth32float" }),
        release: () => {},
        reset: () => {},
    } as any;
    return texture;
}

/** A color texture that wraps the GPU texture of another texture */
function ColorOver(context: IContext, texture: InternalTexture): InternalTexture {
    const color = new InternalTexture(context.engine, InternalTextureSource.External, true);
    color.width = color.height = 16;
    color.format = Constants.TEXTUREFORMAT_R;
    color.type = Constants.TEXTURETYPE_FLOAT;
    color.isReady = true;
    color._hardwareTexture = { ...texture._hardwareTexture!, format: "r32float" } as any;
    return color;
}

/** Sets which attachments a resolve of a render target resolves */
function ResolveOnly(target: RenderTargetWrapper, what: { colors?: boolean; depth?: boolean; stencil?: boolean }): void {
    target.resolveMSAAColors = !!what.colors;
    target.resolveMSAADepth = !!what.depth;
    target.resolveMSAAStencil = !!what.stencil;
}

function RunScenario(name: string, lazy: boolean): IContext {
    const scenario = Scenarios[name];
    const context = CreateContext(lazy, { useReverseDepthBuffer: scenario.reverseDepth });
    if (scenario.target) {
        context.engine.bindFramebuffer(context[scenario.target]);
    }
    for (const step of scenario.steps) {
        step(context);
    }
    // as a scene does once the camera has rendered
    context.engine._flushLazyClear();
    // as the frame does before its commands are submitted: the render pass in progress ends, and resolves its colors (a resolve
    // writes the whole resolve target, so only the last one before a read is seen)
    context.engine._endCurrentRenderPass();
    return context;
}

describe("Lazy clear with WebGPU", () => {
    afterEach(() => {
        for (const engine of EngineStore.Instances.slice()) {
            (engine as any)._device = undefined;
            EngineStore.Instances.splice(EngineStore.Instances.indexOf(engine), 1);
        }
        vi.unstubAllGlobals();
    });

    describe.each(Object.keys(Scenarios))("of a target that %s", (name) => {
        it("leaves in every texture, and shows to every read, what a clear issued at once does", () => {
            const lazy = RunScenario(name, true);
            const eager = RunScenario(name, false);

            expect(lazy.contents).toEqual(eager.contents);
            expect(lazy.reads).toEqual(eager.reads);
            // nothing the device rejects: a render pass begun while another is open
            expect(lazy.reads.filter((read) => read.startsWith("error"))).toEqual([]);
        });

        it("leaves the state of the engine as a clear issued at once does", () => {
            const lazy = RunScenario(name, true);
            const eager = RunScenario(name, false);

            expect(lazy.state()).toEqual(eager.state());
            expect(lazy.engine._currentRenderTarget === null).toBe(eager.engine._currentRenderTarget === null);
            expect(lazy.engine._lazyClearPending).toBe(false);
            // what is drawn next is drawn into the same target
            lazy.draw("probe");
            eager.draw("probe");
            expect(lazy.contents).toEqual(eager.contents);
        });

        it("starts no more render passes than a clear issued at once does, unless its target is read while another one renders", () => {
            const lazy = RunScenario(name, true);
            const eager = RunScenario(name, false);

            // A target read while another one is drawn into gets its clear in a render pass of its own, and the other target's
            // render pass starts again after it: one more render pass than with a clear issued at once
            const readMeanwhile = [
                "is sampled by another target",
                "is sampled by the canvas",
                "is sampled by a layer of another target",
                "is sampled through another wrapper of its texture",
                "is sampled by another target, with a material that keeps it",
                "is sampled through another wrapper by another target, with a material that keeps it",
                "gives its texture to the target rendered first, while that target is bound",
                "gives its depth texture to the target rendered first, while that target is bound",
            ].includes(name);
            expect(lazy.passes.length).toBeLessThanOrEqual(eager.passes.length + (readMeanwhile ? 1 : 0));
        });
    });

    it("starts the render pass of the canvas with the clear, after the render target rendered first", () => {
        const lazy = RunScenario("renders another target first", true);
        const eager = RunScenario("renders another target first", false);

        expect(eager.passes).toEqual(["canvas (clears color depth stencil)", "b: b", "canvas: mesh"]);
        expect(lazy.passes).toEqual(["b: b", "canvas (clears color depth stencil): mesh"]);
    });

    it("starts the render pass of a render target with the clear, after the render target rendered first", () => {
        const lazy = RunScenario("renders another target first, into a render target", true);
        const eager = RunScenario("renders another target first, into a render target", false);

        expect(eager.passes).toEqual(["a (clears color depth stencil)", "b: b", "a: mesh"]);
        expect(lazy.passes).toEqual(["b: b", "a (clears color depth stencil): mesh"]);
    });

    it("starts one render pass for the clears of the scene and of the camera", () => {
        const lazy = RunScenario("is cleared by its scene and then by its camera", true);
        const eager = RunScenario("is cleared by its scene and then by its camera", false);

        expect(eager.passes).toEqual(["canvas (clears color depth stencil)", "canvas (clears depth stencil): mesh"]);
        expect(lazy.passes).toEqual(["canvas (clears color depth stencil): mesh"]);
    });

    it("keeps the render pass of a second camera whole", () => {
        const lazy = RunScenario("is drawn into, then renders another target before it is cleared", true);
        const eager = RunScenario("is drawn into, then renders another target before it is cleared", false);

        expect(eager.passes).toEqual(["canvas: first", "canvas (clears depth stencil)", "b: b", "canvas: mesh"]);
        expect(lazy.passes).toEqual(["canvas: first", "b: b", "canvas (clears depth stencil): mesh"]);
    });

    it("starts the main render pass with the clear when the default framebuffer is restored", () => {
        const lazy = RunScenario("restores the default framebuffer, which is bound", true);

        expect(lazy.passes).toEqual(["canvas (clears color depth stencil): mesh"]);
    });

    it("issues the recorded clear when snapshot rendering is turned on", () => {
        const context = CreateContext(true);
        context.clearLazily();
        expect(context.engine._lazyClearPending).toBe(true);

        context.engine.snapshotRendering = true;

        expect(context.engine._lazyClearPending).toBe(false);
        expect(context.passes).toEqual(["canvas (clears color depth stencil)"]);
    });

    it("gives the clear a render pass of its own when its target is read while another target renders", () => {
        const lazy = RunScenario("is sampled by another target", true);

        expect(lazy.passes).toEqual(["b: b", "a (clears color depth stencil)", "b: sampler", "a: mesh"]);
    });

    it("issues the clear at once with a scissor, with snapshot rendering, and for a target whose mipmaps are generated when it is unbound", () => {
        expect(RunScenario("clears with the scissor, then disables it", true).passes).toEqual(RunScenario("clears with the scissor, then disables it", false).passes);
        expect(RunScenario("has mipmaps", true).passes).toEqual(RunScenario("has mipmaps", false).passes);

        const context = CreateContext(true);
        (context.engine as any)._snapshotRendering.enabled = true;
        context.clearLazily();
        expect(context.engine._lazyClearPending).toBe(false);
        expect(context.passes).toEqual(["canvas (clears color depth stencil)"]);
    });

    it("keeps the render pass of a multisampled target whole: the render passes resolve its colors", () => {
        const lazy = RunScenario("is multisampled", true);
        const eager = RunScenario("is multisampled", false);

        expect(eager.passes).toEqual(["multisampled (clears color depth stencil)", "b: b", "multisampled: mesh"]);
        expect(lazy.passes).toEqual(["b: b", "multisampled (clears color depth stencil): mesh"]);
    });

    it("resolves the depth of another render target without issuing the clear, unless the clear writes the depth it resolves", () => {
        // the depth resolve does not read or write the color the render targets share
        expect(RunScenario("wraps its color in a multisampled render target whose depth only is resolved while another target is bound", true).passes).toEqual([
            "b: b",
            "multisampled (depth resolve)",
            "a (clears color depth stencil): mesh",
        ]);
        // a clear without the depth, and a resolve without the depth (WebGPU resolves no stencil), leave the shared depth as they found it
        for (const name of [
            "is cleared without its depth, and wraps its depth in a multisampled render target whose depth only is resolved while another target is bound",
            "wraps its depth in a multisampled render target whose stencil only is resolved while another target is bound",
        ]) {
            const lazy = RunScenario(name, true);
            expect(lazy.passes[lazy.passes.length - 1]).toMatch(/^a \(clears color( depth stencil)?\): mesh$/);
            expect(lazy.passes.filter((pass) => pass.startsWith("a (clears"))).toHaveLength(1);
        }

        // the depth they share: the clear comes first, and the render pass it starts ends before the depth resolve begins its own
        const lazy = RunScenario("wraps its depth in a multisampled render target whose depth only is resolved while it is bound", true);
        expect(lazy.passes).toEqual(["a (clears color depth stencil)", "a (depth resolve)", "a: mesh"]);
        expect(lazy.contents["a resolved"].depth).toEqual(["cleared to 1"]);
        expect(lazy.reads).toEqual([]);

        // the resolve target of the depth, given to a as its color: the clear of the color comes first, and the depth it resolves stays
        const resolveTarget = RunScenario(
            "is cleared without its depth, and is given as its color the resolve target of the depth of a multisampled render target resolved while another target is bound",
            true
        );
        expect(resolveTarget.passes.slice(-3)).toEqual(["depth resolve (clears color)", "depth resolve (depth resolve)", "depth resolve: mesh"]);
        expect(resolveTarget.contents["depth resolve"].color[0]).toMatch(/^resolved depth /);
        expect(resolveTarget.reads).toEqual([]);

        // the colors: the resolve of the color they share comes after the clear
        const colors = RunScenario("wraps its color in a multisampled render target whose colors only are resolved while it is bound", true);
        expect(colors.passes.slice(0, 2)).toEqual(["a (clears color depth stencil)", "a"]);
        expect(colors.contents["a resolved"].color).toEqual(["cleared to 0,0,1,1"]);
        expect(colors.reads).toEqual([]);
    });

    it("issues the clear before an occlusion query begins, and not while one is open", () => {
        const lazy = RunScenario("is sampled by the occlusion query of another target", true);
        expect(lazy.passes).toEqual(["a (clears color depth stencil)", "b: b, sampler", "a: mesh"]);

        const context = CreateContext(true);
        context.engine.bindFramebuffer(context.b);
        context.engine.beginOcclusionQuery(0, 0);
        context.engine.endOcclusionQuery(0);
        context.engine.bindFramebuffer(context.a);
        context.engine.beginOcclusionQuery(0, 0);
        context.clearLazily();
        expect(context.engine._lazyClearPending).toBe(false);
    });

    it("checks the textures of a material context once while it does not change", () => {
        const lazy = RunScenario("renders another target first, with a material that keeps another texture", true);
        expect(lazy.passes).toEqual(["b: material", "a (clears color depth stencil): mesh"]);

        const context = CreateContext(true);
        context.engine.bindFramebuffer(context.a);
        context.keepInMaterial(context.mipmapped);
        context.clearLazily();
        context.engine.bindFramebuffer(context.b);
        const flushOfTexture = vi.spyOn(context.engine, "_flushLazyClearOfTexture");
        context.drawWithMaterial();
        context.drawWithMaterial();
        expect(flushOfTexture).toHaveBeenCalledTimes(1);
        // a texture set since is checked
        (context.engine as any)._currentMaterialContext.setTexture("sampler", context.a.texture);
        context.drawWithMaterial();
        expect(context.engine._lazyClearPending).toBe(false);
    });

    it("by default, issues at once the clear of the canvas, and records the clear of a render target", () => {
        const context = CreateContext(true);
        context.engine.lazyCanvasClear = false;
        context.clearLazily();
        expect(context.engine._lazyClearPending).toBe(false);
        expect(context.passes).toEqual(["canvas (clears color depth stencil)"]);

        context.engine.bindFramebuffer(context.a);
        context.clearLazily();
        expect(context.engine._lazyClearPending).toBe(true);
    });
});
