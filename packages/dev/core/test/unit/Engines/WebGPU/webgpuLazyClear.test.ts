import { afterEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { EngineStore } from "core/Engines/engineStore";
import { type RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { WebGPURenderTargetWrapper } from "core/Engines/WebGPU/webgpuRenderTargetWrapper";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Color4 } from "core/Maths/math.color";

import "core/Engines/AbstractEngine/abstractEngine.states";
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
    contents: Record<string, IBuffers>;
    reads: string[];
    /** The render passes, in order: their target, what they clear when they start, and what they draw */
    passes: string[];
    clearLazily: (color?: Color4 | null, depth?: boolean, stencil?: boolean) => void;
    draw: (what?: string) => void;
    sample: (target: RenderTargetWrapper) => void;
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

    const contents: Record<string, IBuffers> = {};
    const reads: string[] = [];
    const passes: string[] = [];
    // what each texture view holds: a color, or a depth and a stencil
    const buffers = (name: string): IBuffers => (contents[name] ||= { color: [], depth: [], stencil: [] });
    let sampled: string | null = null;
    let currentPass: { index: number; color: string | null; depth: string | null; draws: string[]; state: string } | null = null;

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
            currentPass = { index: passes.length, color: colorName, depth: depthName, draws: [], state: `${colorName}${clears.length ? ` (clears ${clears.join(" ")})` : ""}` };
            passes.push("");
            describe();
            const pass = currentPass;
            return {
                label: descriptor.label,
                draw: (what: string) => {
                    const sampling = sampled ? ` sampling ${sampled}=${JSON.stringify(contents[sampled] ?? null)}` : "";
                    const drawn = `draw ${what}${sampling}`;
                    buffers(pass.color!).color.push(drawn);
                    if (pass.depth) {
                        buffers(pass.depth).depth.push(drawn);
                        buffers(pass.depth).stencil.push(drawn);
                    }
                    pass.draws.push(what);
                    describe();
                },
                end: () => {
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
    // what the canvas holds when the frame's commands are submitted is what is presented
    internals._device = { queue: { submit: () => reads.push(`submitted: ${JSON.stringify(contents["canvas"] ?? null)}`) }, createCommandEncoder: () => internals._renderEncoder };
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
            reads.push(`${texture.name}: ${JSON.stringify(contents[texture.name] ?? null)}`);
            return Promise.resolve(new Uint8Array(4));
        },
        destroyDeferredTextures: () => {},
        setCommandEncoder: () => {},
        releaseTexture: () => {},
    };
    internals._isStencilEnable = true;

    // The swap chain and its depth texture, as _initializeMainAttachments sets them up
    const swapChain = { name: "canvas", format: "bgra8unorm", createView: () => ({ name: "canvas" }) };
    internals._context = { getCurrentTexture: () => swapChain };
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
        texture._hardwareTexture = { underlyingResource: { name }, format: hardwareFormat, getMSAATexture: () => null, release: () => {}, reset: () => {} } as any;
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

    // as WebGPUEngine._draw: the render pass of the bound target is requested, then the draw is encoded in it
    const draw = (what = "mesh") => {
        (engine._getCurrentRenderPass() as any).draw(what);
    };

    return {
        engine,
        a,
        b,
        layers,
        depthOnly,
        mipmapped,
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
        state: () =>
            `depth function ${internals._depthCullingState.depthFunc}, stencil ${internals._stencilStateComposer.enabled}, stencil clear value ${internals._clearStencilValue}`,
    };
}

type Step = (context: IContext) => void;

const Scenarios: { [name: string]: { target?: "a" | "layers" | "depthOnly" | "mipmapped"; steps: Step[]; reverseDepth?: boolean } } = {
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
};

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
            const readMeanwhile = ["is sampled by another target", "is sampled by the canvas", "is sampled by a layer of another target"].includes(name);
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
});
