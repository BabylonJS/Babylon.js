import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { Engine } from "core/Engines/engine";
import { type RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { WebGLHardwareTexture } from "core/Engines/WebGL/webGLHardwareTexture";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { ThinTexture } from "core/Materials/Textures/thinTexture";
import { Color4 } from "core/Maths/math.color";

import "core/Engines/Extensions/engine.multiRender";
import "core/Engines/Extensions/engine.multiview";
import "core/Engines/Extensions/engine.readTexture";
import "core/Engines/Extensions/engine.renderTarget";
import "core/Engines/Extensions/engine.transformFeedback";

import { CreateMockWebGL2Canvas } from "./mockWebGL2Canvas";

/**
 * A WebGL context that keeps what each framebuffer holds: a clear leaves in the buffers it clears, as the write masks, the
 * scissor and the rasterizer state let it, only itself; a draw adds itself to the buffers, with the state it was issued with.
 * The engine under test is the WebGL engine: the lazy clear must leave in every framebuffer what a clear issued at once leaves,
 * show to every read what it would have shown, and leave the context in the same state.
 */
interface IBuffers {
    color: string[];
    depth: string[];
    stencil: string[];
}

interface IContext {
    engine: Engine;
    /** A render target with a depth and stencil buffer */
    a: RenderTargetWrapper;
    /** Another one */
    b: RenderTargetWrapper;
    /** A render target with two layers */
    layers: RenderTargetWrapper;
    /** A multisampled render target */
    multisampled: RenderTargetWrapper;
    /** A render target with mipmaps */
    mipmapped: RenderTargetWrapper;
    /** A render target with an integer format */
    integer: RenderTargetWrapper;
    /** A multiview render target */
    views: RenderTargetWrapper;
    /** Another multiview render target, over the texture arrays of the first */
    sameViews: RenderTargetWrapper;
    /** A multiview render target with the color texture array of the first, and a depth texture array of its own */
    sameColorViews: RenderTargetWrapper;
    /** A multiview render target with the depth texture array of the first, and a color texture array of its own */
    sameDepthViews: RenderTargetWrapper;
    /** A multiview render target with texture arrays of its own */
    otherViews: RenderTargetWrapper;
    /** A space warp render target with the depth texture array of the first multiview render target */
    spaceWarp: RenderTargetWrapper;
    /** Gives a multiview render target the texture arrays of another, as an XR layer does with the images of a frame */
    repoint: (target: RenderTargetWrapper, source: RenderTargetWrapper) => void;
    /** Gives a multiview render target new texture arrays */
    repointToNew: (target: RenderTargetWrapper) => void;
    /** A 2D array texture over the color texture array of the first multiview render target, as an application wraps the image of an XR layer */
    viewsAlias: InternalTexture;
    /** The contents of the framebuffers, by name */
    contents: Record<string, IBuffers>;
    /** What each read saw */
    reads: string[];
    /** The clears, draws and framebuffer binds, in order */
    calls: string[];
    /** Issues a clear as a scene does for the target of a camera */
    clearLazily: (color?: Color4 | null, depth?: boolean, stencil?: boolean) => void;
    draw: (what?: string) => void;
    /** Samples a texture with a draw into the bound framebuffer */
    sample: (target: RenderTargetWrapper) => void;
    /** Samples a texture as a material does, with a draw into the bound framebuffer: the texture stays bound */
    sampleAsMaterial: (target: RenderTargetWrapper) => void;
    /** Draws with an effect that samples the texture bound to its unit, as a material that does not bind its texture again */
    drawWithBoundTexture: () => void;
    /** Another InternalTexture, which wraps the WebGL texture of a: it is created before any clear is recorded */
    aAlias: InternalTexture;
    /** What the browser shows of the canvas, were the frame presented now */
    present: () => void;
}

const Engines: Engine[] = [];
const Blue = new Color4(0, 0, 1, 1);
const Red = new Color4(1, 0, 0, 1);

function CreateContext(lazy: boolean, options: { useReverseDepthBuffer?: boolean; preserveDrawingBuffer?: boolean } = {}): IContext {
    const { canvas, context } = CreateMockWebGL2Canvas();
    const gl = context as any;
    // the bits a clear combines, with their real values
    gl.COLOR_BUFFER_BIT = 0x4000;
    gl.DEPTH_BUFFER_BIT = 0x100;
    gl.STENCIL_BUFFER_BIT = 0x400;

    const contents: Record<string, IBuffers> = {};
    const reads: string[] = [];
    const calls: string[] = [];
    const names = new Map<unknown, string>();
    const state = {
        framebuffer: null as unknown,
        // the layer or the level attached to each framebuffer
        attachments: new Map<unknown, string>(),
        depthMask: true,
        colorMask: true,
        stencilMask: 0xff,
        depthFunc: 0,
        scissor: false,
        scissorBox: "",
        rasterizerDiscard: false,
        dither: true,
        clearColor: "",
        clearDepth: 1,
        clearStencil: 0,
        boundTextures: new Set<unknown>(),
        // the target each texture was first bound to: it is the only one the texture can be bound to
        textureTargets: new Map<unknown, number>(),
        // the framebuffers each texture is attached to
        textureFramebuffers: new Map<unknown, Set<unknown>>(),
        // the depth and stencil renderbuffer of each framebuffer
        renderbuffers: new Map<unknown, unknown>(),
        // the color texture of each framebuffer
        colorTextures: new Map<unknown, unknown>(),
        // the framebuffers that do not draw into their color attachment
        noDrawBuffer: new Set<unknown>(),
        // the depth texture array of each multiview framebuffer
        depthTextures: new Map<unknown, unknown>(),
    };
    let label = "mesh";
    let nextId = 0;

    // A framebuffer holds what its color texture holds: a framebuffer without a name (the one the engine reads a texture with) is
    // told by the render target its texture belongs to
    const nameOf = (framebuffer: unknown): string => {
        // a multiview framebuffer holds what the texture array attached to it holds: two of them can share one
        let name = framebuffer ? (names.get(state.colorTextures.get(framebuffer)) ?? names.get(framebuffer)) : "canvas";
        if (!name) {
            const texture = state.colorTextures.get(framebuffer);
            for (const [other, otherTexture] of state.colorTextures) {
                if (texture && otherTexture === texture && names.has(other)) {
                    name = names.get(other);
                }
            }
        }
        name ??= `framebuffer ${(framebuffer as { id: number }).id}`;
        const attachment = state.attachments.get(framebuffer);
        return attachment ? `${name} ${attachment}` : name;
    };
    // Each buffer is kept by its own attachment. The color of a framebuffer is the one of its color attachment, which its name
    // tells; its depth and stencil are those of its depth texture or renderbuffer. Framebuffers can share the one and not the other.
    const colors = new Map<string, string[]>();
    const depthStencils = new Map<unknown, { depth: string[]; stencil: string[] }>();
    const depthKeyOf = (framebuffer: unknown): unknown => state.depthTextures.get(framebuffer) ?? state.renderbuffers.get(framebuffer) ?? framebuffer;
    // What a framebuffer holds is told by its color attachment and, when it is the one of another target, by its depth attachment
    const keyOf = (framebuffer: unknown): string => {
        const name = nameOf(framebuffer);
        const depthName = names.get(depthKeyOf(framebuffer));
        const colorName = framebuffer ? (names.get(state.colorTextures.get(framebuffer)) ?? names.get(framebuffer)) : "canvas";
        return depthName === undefined || depthName === colorName ? name : `${name} + depth of ${depthName}`;
    };
    const buffers = (framebuffer: unknown): IBuffers => {
        const name = nameOf(framebuffer);
        let color = colors.get(name);
        if (!color) {
            colors.set(name, (color = []));
        }
        const depthKey = depthKeyOf(framebuffer);
        let depthStencil = depthStencils.get(depthKey);
        if (!depthStencil) {
            depthStencils.set(depthKey, (depthStencil = { depth: [], stencil: [] }));
        }
        const key = keyOf(framebuffer);
        const current = contents[key];
        if (!current || current.color !== color || current.depth !== depthStencil.depth) {
            contents[key] = { color, depth: depthStencil.depth, stencil: depthStencil.stencil };
        }
        return contents[key];
    };
    const held = (framebuffer: unknown): string => JSON.stringify(contents[keyOf(framebuffer)] ?? null);
    const where = () => (state.scissor ? ` in ${state.scissorBox}` : "");

    gl.createFramebuffer = () => ({ id: ++nextId });
    gl.createTexture = () => ({ id: ++nextId });
    gl.createRenderbuffer = () => ({ id: ++nextId });
    gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
    // what is deleted cannot be used anymore
    const deleted = new Set<unknown>();
    gl.deleteTexture = (texture: unknown) => deleted.add(texture);
    gl.deleteFramebuffer = (framebuffer: unknown) => deleted.add(framebuffer);
    gl.bindFramebuffer = (_target: number, framebuffer: unknown) => {
        if (deleted.has(framebuffer)) {
            reads.push("error: a deleted framebuffer is bound");
        }
        if (state.framebuffer !== framebuffer) {
            state.framebuffer = framebuffer;
            calls.push(`bind ${nameOf(framebuffer)}`);
        }
    };
    // a depth, stencil or depth and stencil attachment that is a texture
    const attachDepthTexture = (texture: unknown) => {
        const key = keyOf(state.framebuffer);
        if (texture) {
            state.depthTextures.set(state.framebuffer, texture);
        } else {
            state.depthTextures.delete(state.framebuffer);
        }
        if (keyOf(state.framebuffer) !== key) {
            delete contents[key];
        }
    };
    gl.framebufferTextureLayer = (_target: number, attachment: number, texture: unknown, level: number, layer: number) => {
        if (attachment === gl.COLOR_ATTACHMENT0) {
            state.attachments.set(state.framebuffer, `layer ${layer}`);
            state.colorTextures.set(state.framebuffer, texture);
        } else {
            attachDepthTexture(texture);
        }
        let framebuffers = state.textureFramebuffers.get(texture);
        if (!framebuffers) {
            state.textureFramebuffers.set(texture, (framebuffers = new Set()));
        }
        framebuffers.add(state.framebuffer);
    };
    gl.framebufferTexture2D = (_target: number, attachment: number, _textureTarget: number, texture: unknown) => {
        if (attachment === gl.COLOR_ATTACHMENT0) {
            state.colorTextures.set(state.framebuffer, texture);
        } else {
            attachDepthTexture(texture);
        }
        let framebuffers = state.textureFramebuffers.get(texture);
        if (!framebuffers) {
            state.textureFramebuffers.set(texture, (framebuffers = new Set()));
        }
        framebuffers.add(state.framebuffer);
    };
    // OVR_multiview2: the texture arrays of a multiview render target are attached at every bind
    const multiview = {
        framebufferTextureMultiviewOVR: (_target: number, attachment: number, texture: unknown) => {
            if (attachment === gl.COLOR_ATTACHMENT0) {
                state.colorTextures.set(state.framebuffer, texture);
                calls.push(`attach ${names.get(texture)}`);
                let framebuffers = state.textureFramebuffers.get(texture);
                if (!framebuffers) {
                    state.textureFramebuffers.set(texture, (framebuffers = new Set()));
                }
                framebuffers.add(state.framebuffer);
            } else {
                attachDepthTexture(texture);
            }
        },
    };
    gl.framebufferRenderbuffer = (_target: number, attachment: number, _renderbufferTarget: number, renderbuffer: unknown) => {
        if (attachment !== gl.COLOR_ATTACHMENT0 && renderbuffer) {
            // the framebuffer keeps its color, and gets the depth and stencil of the renderbuffer
            const key = keyOf(state.framebuffer);
            state.renderbuffers.set(state.framebuffer, renderbuffer);
            if (contents[key]) {
                delete contents[key];
                buffers(state.framebuffer);
            }
        }
    };
    gl.depthMask = (value: boolean) => (state.depthMask = value);
    gl.colorMask = (value: boolean) => (state.colorMask = value);
    gl.stencilMask = (value: number) => (state.stencilMask = value);
    gl.depthFunc = (value: number) => (state.depthFunc = value);
    gl.enable = (capability: number) => {
        if (capability === gl.SCISSOR_TEST) {
            state.scissor = true;
        } else if (capability === gl.RASTERIZER_DISCARD) {
            state.rasterizerDiscard = true;
        } else if (capability === gl.DITHER) {
            state.dither = true;
        }
    };
    gl.disable = (capability: number) => {
        if (capability === gl.SCISSOR_TEST) {
            state.scissor = false;
        } else if (capability === gl.RASTERIZER_DISCARD) {
            state.rasterizerDiscard = false;
        } else if (capability === gl.DITHER) {
            state.dither = false;
        }
    };
    gl.scissor = (x: number, y: number, width: number, height: number) => (state.scissorBox = [x, y, width, height].join(","));
    gl.clearColor = (r: number, g: number, b: number, a: number) => (state.clearColor = [r, g, b, a].join(","));
    gl.clearDepth = (value: number) => (state.clearDepth = value);
    gl.clearStencil = (value: number) => (state.clearStencil = value);
    gl.clear = (mask: number) => {
        calls.push(`clear ${nameOf(state.framebuffer)}`);
        if (deleted.has(state.colorTextures.get(state.framebuffer))) {
            reads.push("error: a framebuffer without its texture is cleared");
        }
        if (state.rasterizerDiscard) {
            return;
        }
        const target = buffers(state.framebuffer);
        const clear = (buffer: keyof IBuffers, value: string) => {
            if (!state.scissor) {
                target[buffer].length = 0;
            }
            target[buffer].push(`cleared to ${value}${where()}`);
        };
        if (mask & gl.COLOR_BUFFER_BIT && state.colorMask && !state.noDrawBuffer.has(state.framebuffer)) {
            clear("color", `${state.clearColor}${state.dither ? "" : " without dithering"}`);
        }
        if (mask & gl.DEPTH_BUFFER_BIT && state.depthMask) {
            clear("depth", `${state.clearDepth}`);
        }
        if (mask & gl.STENCIL_BUFFER_BIT && state.stencilMask) {
            clear("stencil", `${state.clearStencil} with mask ${state.stencilMask}`);
        }
    };
    // a clear of one color attachment
    const clearBuffer = (_buffer: number, _index: number, values: ArrayLike<number>) => {
        calls.push(`clear color of ${nameOf(state.framebuffer)}`);
        if (state.rasterizerDiscard || !state.colorMask) {
            return;
        }
        const target = buffers(state.framebuffer);
        if (!state.scissor) {
            target.color.length = 0;
        }
        target.color.push(`cleared to ${Array.from(values).join(",")}${where()}`);
    };
    gl.clearBufferfv = clearBuffer;
    gl.clearBufferiv = clearBuffer;
    gl.clearBufferuiv = clearBuffer;
    gl.drawBuffers = (drawBuffers: number[]) => {
        if (drawBuffers[0] === gl.NONE) {
            state.noDrawBuffer.add(state.framebuffer);
        } else {
            state.noDrawBuffer.delete(state.framebuffer);
        }
    };
    const drawn = () => {
        calls.push(`draw ${label} into ${nameOf(state.framebuffer)}`);
        if (state.rasterizerDiscard) {
            return;
        }
        const target = buffers(state.framebuffer);
        // what the draw reads of the textures it samples
        let sampled = "";
        for (const texture of state.boundTextures) {
            for (const framebuffer of state.textureFramebuffers.get(texture) ?? []) {
                sampled += ` sampling ${keyOf(framebuffer)}=${held(framebuffer)}`;
            }
        }
        const what = `draw ${label}${where()} with depth function ${state.depthFunc}${sampled}`;
        if (state.colorMask && !state.noDrawBuffer.has(state.framebuffer)) {
            target.color.push(what);
        }
        if (state.depthMask) {
            target.depth.push(what);
        }
        if (state.stencilMask) {
            target.stencil.push(`${what} with mask ${state.stencilMask}`);
        }
    };
    gl.drawElements = drawn;
    gl.drawArrays = drawn;
    gl.drawElementsInstanced = drawn;
    gl.drawArraysInstanced = drawn;
    gl.bindTexture = (target: number, texture: unknown) => {
        // one texture unit is enough: the engine binds a texture to sample it, or null
        state.boundTextures.clear();
        if (texture) {
            // INVALID_OPERATION: a texture keeps the target it was first bound to (OpenGL ES 3.0, 3.8.1)
            const firstTarget = state.textureTargets.get(texture);
            if (firstTarget === undefined) {
                state.textureTargets.set(texture, target);
            } else if (firstTarget !== target) {
                reads.push(`error: ${names.get(texture) ?? "a texture"} is bound to another target than its own`);
            }
            state.boundTextures.add(texture);
        }
    };
    gl.readPixels = () => {
        reads.push(`${keyOf(state.framebuffer)}: ${held(state.framebuffer)}`);
    };
    gl.blitFramebuffer = () => {
        calls.push("resolve");
    };
    gl.generateMipmap = () => {
        calls.push("generate mipmaps");
        for (const texture of state.boundTextures) {
            for (const framebuffer of state.textureFramebuffers.get(texture) ?? []) {
                reads.push(`mipmaps of ${keyOf(framebuffer)}: ${held(framebuffer)}`);
            }
        }
    };

    // resizing the canvas resets its drawing buffer
    let canvasWidth = canvas.width;
    Object.defineProperty(canvas, "width", {
        get: () => canvasWidth,
        set: (value: number) => {
            canvasWidth = value;
            const target = buffers(null);
            target.color.length = target.depth.length = target.stencil.length = 0;
            target.color.push("reset");
        },
    });

    const engine = new Engine(canvas, false, { stencil: true, ...options });
    Engines.push(engine);
    engine.lazyClear = lazy;
    // the canvas too: what follows does not read it without the engine (see lazyCanvasClear)
    engine.lazyCanvasClear = lazy;

    const create = (name: string, creationOptions: object = {}, size: number | { width: number; height: number; layers: number } = 16): RenderTargetWrapper => {
        const target = engine.createRenderTargetTexture(size, { generateDepthBuffer: true, generateStencilBuffer: true, generateMipMaps: false, ...creationOptions });
        names.set((target as any)._framebuffer, name);
        // its attachments: another framebuffer that is given one of them holds what it holds
        const colorTexture = target.texture?._hardwareTexture?.underlyingResource;
        if (colorTexture) {
            names.set(colorTexture, name);
        }
        if ((target as any)._depthStencilBuffer) {
            names.set((target as any)._depthStencilBuffer, name);
        }
        if ((target as any)._MSAAFramebuffer) {
            names.set((target as any)._MSAAFramebuffer, `${name} (multisampled)`);
        }
        return target;
    };
    const a = create("a");
    const b = create("b");
    const layers = create("layers", {}, { width: 16, height: 16, layers: 2 });
    const multisampled = create("multisampled", { samples: 4 });
    const mipmapped = create("mipmapped", { generateMipMaps: true });
    const integer = create("integer", { format: Constants.TEXTUREFORMAT_RGBA_INTEGER, type: Constants.TEXTURETYPE_UNSIGNED_INTEGER });
    engine.getCaps().multiview = multiview;
    const createViews = (name: string, color?: unknown, depth?: unknown): RenderTargetWrapper => {
        const target = engine.createMultiviewRenderTargetTexture(16, 16, color as WebGLTexture, depth as WebGLTexture);
        // the texture arrays that are its own
        if (!color) {
            names.set((target as any)._colorTextureArray, name);
        }
        if (!depth) {
            names.set((target as any)._depthStencilTextureArray, name);
        }
        return target;
    };
    const views = createViews("views");
    const sameViews = createViews("", (views as any)._colorTextureArray, (views as any)._depthStencilTextureArray);
    const sameColorViews = createViews("views with the same color", (views as any)._colorTextureArray);
    const sameDepthViews = createViews("views with the same depth", undefined, (views as any)._depthStencilTextureArray);
    const otherViews = createViews("other views");
    const spaceWarp = createViews("motion vectors", undefined, (views as any)._depthStencilTextureArray);
    // The alias exists before any clear is recorded, and is not bound to be created: nothing but its use issues a clear
    const viewsAlias = new InternalTexture(engine, InternalTextureSource.External, true);
    viewsAlias._hardwareTexture = new WebGLHardwareTexture((views as any)._colorTextureArray, gl);
    viewsAlias.is2DArray = true;
    viewsAlias.baseWidth = viewsAlias.width = 16;
    viewsAlias.baseHeight = viewsAlias.height = 16;
    viewsAlias.depth = 2;
    viewsAlias.isReady = true;
    // wrapping binds the texture to set its sampling mode: it is done here, so that only the use of the alias issues a clear
    const aAlias = engine.wrapWebGLTexture(a.texture!._hardwareTexture!.underlyingResource, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, 16, 16);
    engine.restoreDefaultFramebuffer();
    calls.length = 0;
    reads.length = 0;
    for (const name in contents) {
        delete contents[name];
    }

    const draw = (what = "mesh") => {
        label = what;
        engine.drawElementsType(Constants.MATERIAL_TriangleFillMode, 0, 3);
        label = "mesh";
    };

    return {
        engine,
        a,
        b,
        layers,
        multisampled,
        mipmapped,
        integer,
        views,
        sameViews,
        sameColorViews,
        sameDepthViews,
        otherViews,
        spaceWarp,
        repoint: (target, source) => {
            (target as any)._colorTextureArray = (source as any)._colorTextureArray;
            (target as any)._depthStencilTextureArray = (source as any)._depthStencilTextureArray;
        },
        repointToNew: (target) => {
            names.set(((target as any)._colorTextureArray = gl.createTexture()), "new views");
            names.set(((target as any)._depthStencilTextureArray = gl.createTexture()), "new views");
        },
        viewsAlias,
        contents,
        reads,
        calls,
        clearLazily: (color = Blue, depth = true, stencil = true) => {
            engine._deferClears = true;
            engine.clear(color, true, depth, stencil);
            engine._deferClears = false;
        },
        draw,
        sample: (target) => {
            engine._bindTexture(0, target.texture, "sampler");
            draw("sampler");
            engine._bindTexture(0, null, "sampler");
        },
        sampleAsMaterial: (target) => {
            engine._setTexture(0, new ThinTexture(target.texture));
            draw("material");
        },
        drawWithBoundTexture: () => {
            (engine as any)._currentEffect = { _samplerList: ["sampler"] };
            draw("material again");
        },
        aAlias,
        present: () => {
            reads.push(`presented: ${JSON.stringify(contents["canvas"] ?? null)}`);
        },
    };
}

type Step = (context: IContext) => void;

function Run(steps: Step[], lazy: boolean, options?: { useReverseDepthBuffer?: boolean }): IContext {
    const context = CreateContext(lazy, options);
    for (const step of steps) {
        step(context);
    }
    // as a scene does once the camera has rendered
    context.engine._flushLazyClear();
    return context;
}

// What an application, or the engine, can do between the clear of a camera's target and the camera's first draw into it. Each
// scenario starts with the target bound.
const Scenarios: { [name: string]: { target?: "canvas" | "a" | "layers" | "multisampled" | "mipmapped" | "views"; steps: Step[]; reverseDepth?: boolean } } = {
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
    "disables depth writes before its first draw": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.setDepthWrite(false), (c) => c.draw(), (c) => c.engine.setDepthWrite(true), (c) => c.draw("second")],
    },
    "disables color writes before its first draw": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.setColorWrite(false), (c) => c.draw(), (c) => c.engine.setColorWrite(true), (c) => c.draw("second")],
    },
    "changes the stencil mask before its first draw": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.setStencilMask(0x0f), (c) => c.draw(), (c) => c.engine.setStencilMask(0xff), (c) => c.draw("second")],
    },
    "clears with depth writes disabled, then enables them": {
        steps: [(c) => c.engine.setDepthWrite(false), (c) => c.clearLazily(), (c) => c.engine.setDepthWrite(true), (c) => c.draw()],
    },
    "clears with color writes disabled, then enables them": {
        steps: [(c) => c.engine.setColorWrite(false), (c) => c.clearLazily(), (c) => c.engine.setColorWrite(true), (c) => c.draw()],
    },
    "clears with a stencil mask, then changes it": {
        steps: [(c) => c.engine.setStencilMask(0x0f), (c) => c.clearLazily(), (c) => c.engine.setStencilMask(0xff), (c) => c.draw()],
    },
    "changes the write masks while another target renders": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine.setDepthWrite(false),
            (c) => c.engine.setColorWrite(false),
            (c) => c.draw("b"),
            (c) => c.engine.unBindFramebuffer(c.b),
            (c) => c.draw(),
            (c) => c.engine.setDepthWrite(true),
            (c) => c.engine.setColorWrite(true),
            (c) => c.draw("second"),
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
    "enables the scissor before its first draw": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.enableScissor(0, 0, 8, 8), (c) => c.draw(), (c) => c.engine.disableScissor()],
    },
    "clears with the scissor, then disables it": {
        steps: [(c) => c.draw("before"), (c) => c.engine.enableScissor(0, 0, 8, 8), (c) => c.clearLazily(), (c) => c.engine.disableScissor(), (c) => c.draw()],
    },
    "changes the scissor while another target renders": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine.enableScissor(0, 0, 8, 8),
            (c) => c.draw("b"),
            (c) => c.engine.disableScissor(),
            (c) => c.engine.unBindFramebuffer(c.b),
            (c) => c.draw(),
        ],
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
    "clears one of its color attachments": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine._clearColorAttachment(0, Red, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE), (c) => c.draw()],
    },
    "is cleared by its scene and then by its camera": { steps: [(c) => c.clearLazily(), (c) => c.clearLazily(null, true, true), (c) => c.draw()] },
    "is cleared twice, with other colors": { steps: [(c) => c.clearLazily(), (c) => c.clearLazily(Red, false, false), (c) => c.draw()] },
    "is cleared twice, with other write masks": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.setDepthWrite(false), (c) => c.clearLazily(Red, true, true), (c) => c.engine.setDepthWrite(true), (c) => c.draw()],
    },
    "is cleared twice, with depth writes disabled the second time": {
        steps: [
            (c) => c.draw("before"),
            (c) => c.clearLazily(Blue, false, false),
            (c) => c.engine.setDepthWrite(false),
            (c) => c.clearLazily(null, true, true),
            (c) => c.engine.setDepthWrite(true),
            (c) => c.draw(),
        ],
    },
    "is cleared twice, with color writes disabled the second time": {
        steps: [
            (c) => c.draw("before"),
            (c) => c.clearLazily(null, true, true),
            (c) => c.engine.setColorWrite(false),
            (c) => c.clearLazily(Red, false, false),
            (c) => c.engine.setColorWrite(true),
            (c) => c.draw(),
        ],
    },
    "is cleared twice, with another stencil mask the second time": {
        steps: [
            (c) => c.draw("before"),
            (c) => c.clearLazily(Blue, false, false),
            (c) => c.engine.setStencilMask(0),
            (c) => c.clearLazily(null, false, true),
            (c) => c.engine.setStencilMask(0xff),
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
    "is read back": { steps: [(c) => c.clearLazily(), (c) => void c.engine.readPixels(0, 0, 1, 1), (c) => c.draw()] },
    "is read back while another target is bound": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.engine._readTexturePixelsSync(c.a.texture!, 1, 1), (c) => c.draw("b")],
    },
    "is sampled by another target, with a texture that is bound already": {
        target: "a",
        steps: [
            (c) => c.sampleAsMaterial(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.sampleAsMaterial(c.a),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is sampled by a target with an integer format": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.integer), (c) => c.sample(c.a), (c) => c.engine.bindFramebuffer(c.a), (c) => c.draw()],
    },
    "is drawn into by its unbind callback": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.unBindFramebuffer(c.a, false, () => c.draw("callback"))],
    },
    "has its texture released": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.engine._releaseTexture(c.a.texture!), (c) => c.draw("b")],
    },
    "is sampled by another target": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.sample(c.a), (c) => c.engine.bindFramebuffer(c.a), (c) => c.draw()],
    },
    "samples another target": {
        target: "a",
        steps: [(c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.engine.bindFramebuffer(c.a), (c) => c.clearLazily(), (c) => c.sample(c.b)],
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
    "shares its depth buffer with the target rendered first": {
        target: "a",
        steps: [(c) => c.a.shareDepth(c.b), (c) => c.engine.bindFramebuffer(c.a), (c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b")],
    },
    "is given the depth buffer of another target": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.b.shareDepth(c.a), (c) => c.engine.bindFramebuffer(c.a), (c) => c.draw()],
    },
    "is disposed while another target is bound": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.a.dispose(), (c) => c.draw("b")],
    },
    "gets other samples": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.a.setSamples(4), (c) => c.draw("b")],
    },
    "is resized": { steps: [(c) => c.clearLazily(), (c) => c.engine.setSize(32, 32), (c) => c.draw()] },
    "is resized while another target is bound": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.engine.setSize(32, 32), (c) => c.engine.unBindFramebuffer(c.b), (c) => c.draw()],
    },
    "ends its frame while another target is bound": {
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.engine.endFrame(), (c) => c.present()],
    },
    "ends its frame at once": { steps: [(c) => c.clearLazily(), (c) => c.engine.endFrame(), (c) => c.present()] },
    "changes the dithering before its first draw": { steps: [(c) => c.clearLazily(), (c) => c.engine.setDitheringState(false), (c) => c.draw()] },
    "updates particles with transform feedback first": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.setRasterizerState(false),
            (c) => c.engine.drawArraysType(Constants.MATERIAL_PointFillMode, 0, 4),
            (c) => c.engine.setRasterizerState(true),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.unBindFramebuffer(c.b),
            (c) => c.draw(),
        ],
    },
    "is read back while the rasterizer is disabled": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.setRasterizerState(false),
            (c) => void c.engine.readPixels(0, 0, 1, 1),
            (c) => c.engine.setRasterizerState(true),
            (c) => c.draw(),
        ],
    },
    "is drawn into by the unbind callback of another target": {
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine.unBindFramebuffer(c.b, false, () => c.draw("callback")),
            (c) => c.draw(),
        ],
    },
    "is unbound with a callback that reads it": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.unBindFramebuffer(c.a, false, () => void c.engine.readPixels(0, 0, 1, 1))],
    },
    "is cleared by a scene while another camera's target waits for its clear": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.clearLazily(Red), (c) => c.draw("b"), (c) => c.engine.bindFramebuffer(c.a), (c) => c.draw()],
    },
    "is multisampled": {
        target: "multisampled",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.engine.bindFramebuffer(c.multisampled), (c) => c.draw()],
    },
    "has mipmaps": {
        target: "mipmapped",
        steps: [(c) => c.clearLazily(), (c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("b"), (c) => c.engine.bindFramebuffer(c.mipmapped), (c) => c.draw()],
    },
    "is drawn into after the application resolved another target": {
        steps: [(c) => c.clearLazily(), (c) => c.multisampled.resolveMSAATextures(), (c) => c.draw()],
    },
    "is resolved by the application": {
        target: "a",
        steps: [(c) => c.clearLazily(), (c) => c.engine.resolveFramebuffer(c.multisampled), (c) => c.draw()],
    },
    "changes its draw buffers": { target: "a", steps: [(c) => c.clearLazily(), (c) => c.engine.bindAttachments([(c.engine as any)._gl.NONE]), (c) => c.draw()] },
    "is read back while another target renders with a reversed depth buffer": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => (c.engine.useReverseDepthBuffer = true),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine._readTexturePixelsSync(c.a.texture!, 1, 1),
            (c) => (c.engine.useReverseDepthBuffer = false),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is read back while another target renders without the reversed depth buffer it was cleared with": {
        target: "a",
        reverseDepth: true,
        steps: [
            (c) => c.clearLazily(),
            (c) => (c.engine.useReverseDepthBuffer = false),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.engine._readTexturePixelsSync(c.a.texture!, 1, 1),
            (c) => (c.engine.useReverseDepthBuffer = true),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "reverses the depth buffer before its first draw": { steps: [(c) => c.clearLazily(), (c) => (c.engine.useReverseDepthBuffer = true), (c) => c.draw()] },
    "is cleared twice, with the depth buffer reversed in between": {
        steps: [(c) => c.clearLazily(Blue, false), (c) => (c.engine.useReverseDepthBuffer = true), (c) => c.clearLazily(null, true, true), (c) => c.draw()],
    },
    "is cleared twice, with the depth buffer reversed in between, the second time without its depth": {
        steps: [(c) => c.clearLazily(), (c) => (c.engine.useReverseDepthBuffer = true), (c) => c.clearLazily(Red, false, false), (c) => c.draw()],
    },
    "is sampled through another wrapper of its texture": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => {
                c.engine._bindTexture(0, c.aAlias, "sampler");
                c.draw("sampler");
            },
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "gives its texture to the target rendered first, while that target is bound": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.b.setTexture(c.a.texture!, 0, false),
            (c) => c.draw("b"),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "gives another wrapper of its texture to the target rendered first, while that target is bound": {
        target: "a",
        steps: [
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.b.setTexture(c.aAlias, 0, false),
            (c) => c.draw("b"),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "is sampled by another target, with a texture that stays bound to the unit of the sampler": {
        target: "a",
        steps: [
            (c) => c.sampleAsMaterial(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.drawWithBoundTexture(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "renders another target first, with an effect that samples another texture": {
        target: "a",
        steps: [
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.sampleAsMaterial(c.mipmapped),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.drawWithBoundTexture(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
};

// A multiview render target keeps its attachments in two texture arrays, outside its textures, and attaches them at every bind.
// Each scenario clears the first multiview render target, then uses another render target, or a texture, before drawing into it.
const MultiviewUses: { [name: string]: { steps: Step[]; shares: boolean } } = {
    "another multiview render target over the same texture arrays": { shares: true, steps: [(c) => c.engine.bindMultiviewFramebuffer(c.sameViews), (c) => c.draw("other")] },
    "another multiview render target over the same color texture array": {
        shares: true,
        steps: [(c) => c.engine.bindMultiviewFramebuffer(c.sameColorViews), (c) => c.draw("other")],
    },
    "another multiview render target over the same depth texture array": {
        shares: true,
        steps: [(c) => c.engine.bindMultiviewFramebuffer(c.sameDepthViews), (c) => c.draw("other")],
    },
    "a space warp render target over the same depth texture array": { shares: true, steps: [(c) => c.engine.bindSpaceWarpFramebuffer(c.spaceWarp), (c) => c.draw("other")] },
    "a multiview render target that is given its texture arrays, and is bound again": {
        shares: true,
        steps: [
            (c) => c.engine.bindMultiviewFramebuffer(c.otherViews),
            (c) => c.repoint(c.otherViews, c.views),
            (c) => c.engine.bindMultiviewFramebuffer(c.otherViews),
            (c) => c.draw("other"),
        ],
    },
    "a multiview render target that is given its texture arrays while another target is bound": {
        shares: true,
        steps: [(c) => c.engine.bindFramebuffer(c.b), (c) => c.repoint(c.otherViews, c.views), (c) => c.engine.bindMultiviewFramebuffer(c.otherViews), (c) => c.draw("other")],
    },
    "a texture that wraps its color texture array, sampled into another target": {
        shares: true,
        steps: [
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => {
                c.calls.push(`sample the alias, clear ${c.engine._lazyClearPending ? "recorded" : "issued"}`);
                c.engine._bindTexture(0, c.viewsAlias, "sampler");
                c.draw("other");
                c.engine._bindTexture(0, null, "sampler");
            },
        ],
    },
    "new texture arrays of its own, given while another target is bound": {
        shares: true,
        steps: [(c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("other"), (c) => c.repointToNew(c.views)],
    },
    "a multiview render target with texture arrays of its own": { shares: false, steps: [(c) => c.engine.bindMultiviewFramebuffer(c.otherViews), (c) => c.draw("other")] },
    "a render target": { shares: false, steps: [(c) => c.engine.bindFramebuffer(c.b), (c) => c.draw("other")] },
};
for (const name in MultiviewUses) {
    Scenarios[`is a multiview render target, and uses ${name} first`] = {
        target: "views",
        steps: [(c) => c.clearLazily(), ...MultiviewUses[name].steps, (c) => c.engine.bindMultiviewFramebuffer(c.views), (c) => c.draw()],
    };
}

function RunScenario(name: string, lazy: boolean): IContext {
    const scenario = Scenarios[name];
    const bind: Step = (c) => {
        if (scenario.target === "views") {
            c.engine.bindMultiviewFramebuffer(c.views);
        } else if (scenario.target && scenario.target !== "canvas") {
            c.engine.bindFramebuffer(c[scenario.target]);
        }
    };
    return Run([bind, ...scenario.steps], lazy, { useReverseDepthBuffer: scenario.reverseDepth });
}

describe("Lazy clear with WebGL", () => {
    beforeEach(() => {
        vi.stubGlobal("WebGL2RenderingContext", { SRGB: 0x8c40, SRGB8: 0x8c41, SRGB8_ALPHA8: 0x8c43 });
    });

    afterEach(() => {
        for (const engine of Engines.splice(0)) {
            engine.dispose();
        }
        vi.unstubAllGlobals();
    });

    describe.each(Object.keys(Scenarios))("of a target that %s", (name) => {
        it("leaves in every framebuffer, and shows to every read, what a clear issued at once does", () => {
            const lazy = RunScenario(name, true);
            const eager = RunScenario(name, false);

            expect(lazy.contents).toEqual(eager.contents);
            expect(lazy.reads).toEqual(eager.reads);
            // nothing the context rejects: a deleted object, a texture bound to another target than its own
            expect(lazy.reads.filter((read) => read.startsWith("error"))).toEqual([]);
        });

        it("leaves the state of the context as a clear issued at once does", () => {
            const lazy = RunScenario(name, true);
            const eager = RunScenario(name, false);
            // a draw that follows tells the write masks, the depth function, the scissor and the bound framebuffer
            lazy.draw("probe");
            eager.draw("probe");

            expect(lazy.calls[lazy.calls.length - 1]).toEqual(eager.calls[eager.calls.length - 1]);
            expect(lazy.contents).toEqual(eager.contents);
        });
    });

    it("clears the canvas in the pass that draws into it, after the render target rendered first", () => {
        const lazy = RunScenario("renders another target first", true);
        const eager = RunScenario("renders another target first", false);

        expect(eager.calls).toEqual(["clear canvas", "bind b", "draw b into b", "bind canvas", "draw mesh into canvas"]);
        expect(lazy.calls).toEqual(["bind b", "draw b into b", "bind canvas", "clear canvas", "draw mesh into canvas"]);
    });

    it("clears a render target in the pass that draws into it, after the render target rendered first", () => {
        const lazy = RunScenario("renders another target first, into a render target", true);

        expect(lazy.calls).toEqual(["bind a", "bind b", "draw b into b", "bind a", "clear a", "draw mesh into a"]);
    });

    it("issues one clear for the clears of the scene and of the camera", () => {
        const lazy = RunScenario("is cleared by its scene and then by its camera", true);

        expect(lazy.calls).toEqual(["clear canvas", "draw mesh into canvas"]);
    });

    it("does not issue the clear for a draw that the rasterizer discards", () => {
        const lazy = RunScenario("updates particles with transform feedback first", true);

        expect(lazy.calls).toEqual(["draw mesh into canvas", "bind b", "draw b into b", "bind canvas", "clear canvas", "draw mesh into canvas"]);
    });

    it("issues the clear at once for a target the engine resolves or generates the mipmaps of when it is unbound", () => {
        expect(RunScenario("is multisampled", true).calls).toEqual(RunScenario("is multisampled", false).calls);
        expect(RunScenario("has mipmaps", true).calls).toEqual(RunScenario("has mipmaps", false).calls);
    });

    it("lets a scene record the clear that starts a frame for a render target, and for a canvas whose drawing buffer is preserved", () => {
        // The browser clears the drawing buffer of a canvas before the first draw of a frame, unless the frame starts with a clear
        const context = CreateContext(true);
        expect(context.engine._canDeferFrameClear()).toBe(false);
        context.engine.bindFramebuffer(context.a);
        expect(context.engine._canDeferFrameClear()).toBe(true);

        expect(CreateContext(true, { preserveDrawingBuffer: true }).engine._canDeferFrameClear()).toBe(true);
    });

    it("issues every clear at once when lazyClear is off", () => {
        const eager = RunScenario("renders another target first", false);

        expect(eager.engine._lazyClearPending).toBe(false);
        expect(eager.calls[0]).toBe("clear canvas");
    });

    it("issues the clear before a target that is given an attachment of its target draws into it", () => {
        for (const name of [
            "gives its texture to the target rendered first, while that target is bound",
            "gives another wrapper of its texture to the target rendered first, while that target is bound",
        ]) {
            const lazy = RunScenario(name, true);
            // the target rendered first holds the texture of a: what it draws, it draws into a
            expect(lazy.calls.indexOf("clear a")).toBeGreaterThanOrEqual(0);
            expect(lazy.calls.indexOf("draw b into a")).toBeGreaterThanOrEqual(0);
            expect(lazy.calls.indexOf("clear a")).toBeLessThan(lazy.calls.indexOf("draw b into a"));
        }
    });

    it("keeps the clear of a multiview render target recorded until a texture over its color texture array is bound to be sampled", () => {
        const lazy = RunScenario("is a multiview render target, and uses a texture that wraps its color texture array, sampled into another target first", true);

        // the alias is a 2D array texture from the start: binding it is the first thing that reads the array
        expect(lazy.calls.slice(lazy.calls.indexOf("bind b"))).toEqual([
            "bind b",
            "sample the alias, clear recorded",
            "bind views",
            "clear views",
            "bind b",
            "draw other into b",
            "bind views",
            "attach views",
            "draw mesh into views",
        ]);
        expect(lazy.reads).toEqual([]);
    });

    it("keeps apart the depth and stencil of two multiview render targets over the same color texture array", () => {
        const name = "is a multiview render target, and uses another multiview render target over the same color texture array first";
        for (const lazy of [true, false]) {
            const { contents, calls } = RunScenario(name, lazy);
            const own = contents["views"];
            const other = contents["views + depth of views with the same color"];

            expect(calls.filter((call) => call.startsWith("clear") || call.startsWith("draw"))).toEqual(["clear views", "draw other into views", "draw mesh into views"]);
            // both draws go to the shared color, on top of the clear
            expect(other.color).toBe(own.color);
            expect(own.color.map((entry) => entry.split(" ").slice(0, 2).join(" "))).toEqual(["cleared to", "draw other", "draw mesh"]);
            // the other render target draws into its own depth and stencil, which the clear does not reach
            expect(other.depth).not.toBe(own.depth);
            expect(other.stencil).not.toBe(own.stencil);
            expect(other.depth.map((entry) => entry.split(" ").slice(0, 2).join(" "))).toEqual(["draw other"]);
            expect(other.stencil.map((entry) => entry.split(" ").slice(0, 2).join(" "))).toEqual(["draw other"]);
            expect(own.depth.map((entry) => entry.split(" ").slice(0, 2).join(" "))).toEqual(["cleared to", "draw mesh"]);
            expect(own.stencil.map((entry) => entry.split(" ").slice(0, 2).join(" "))).toEqual(["cleared to", "draw mesh"]);
        }
    });

    // The model tells two multiview render targets over the same texture array apart only by their contents: the order of the
    // calls tells the clear is issued before the other render target draws, and stays recorded when nothing is shared.
    it.each(Object.keys(MultiviewUses))("issues the clear of a multiview render target before %s is drawn into or sampled, and only then", (name) => {
        const lazy = RunScenario(`is a multiview render target, and uses ${name} first`, true);
        const clear = lazy.calls.indexOf("clear views");
        const other = lazy.calls.findIndex((call) => call.startsWith("draw other"));

        expect(lazy.calls.filter((call) => call.startsWith("clear"))).toEqual(["clear views"]);
        expect(other).toBeGreaterThanOrEqual(0);
        if (name.startsWith("new texture arrays")) {
            // the clear is the one of the arrays it was recorded for: it is issued before the new ones are attached
            expect(clear).toBeGreaterThan(other);
            expect(clear).toBeLessThan(lazy.calls.lastIndexOf("attach new views"));
        } else if (MultiviewUses[name].shares) {
            expect(clear).toBeLessThan(other);
        } else {
            expect(clear).toBeGreaterThan(other);
            expect(lazy.calls.slice(-2)).toEqual(["clear views", "draw mesh into views"]);
        }
    });

    it("keeps the clear recorded for a draw whose effect samples another texture", () => {
        const lazy = RunScenario("renders another target first, with an effect that samples another texture", true);

        expect(lazy.calls.slice(-4)).toEqual(["draw material again into b", "bind a", "clear a", "draw mesh into a"]);
    });

    it("by default, issues at once the clear of the canvas, and records the clear of a render target", () => {
        const context = CreateContext(true);
        context.engine.lazyCanvasClear = false;
        context.engine.bindFramebuffer(context.a);
        context.engine.restoreDefaultFramebuffer();
        context.clearLazily();
        expect(context.engine._lazyClearPending).toBe(false);

        context.engine.bindFramebuffer(context.a);
        context.clearLazily();
        expect(context.engine._lazyClearPending).toBe(true);
    });

    it("issues no clear when its target is disposed, and forgets it", () => {
        const lazy = RunScenario("is disposed while another target is bound", true);

        expect(lazy.engine._lazyClearPending).toBe(false);
    });
});
