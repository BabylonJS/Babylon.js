import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { Engine } from "core/Engines/engine";
import { type RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { WebGLHardwareTexture } from "core/Engines/WebGL/webGLHardwareTexture";
import { WebGLPipelineContext } from "core/Engines/WebGL/webGLPipelineContext";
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
 * A WebGL context modelled after OpenGL ES 3.0. The contents of an image (a level and a layer or a face of a texture, a
 * renderbuffer, a buffer of the canvas) are kept with the image, whatever is attached to; the attachments are kept per
 * framebuffer object and per attachment point (4.4.2); the draw and the read framebuffer bindings, and the texture bindings of
 * each unit and target, are kept apart. A clear leaves in the images it clears, as the write masks, the scissor and the
 * rasterizer state let it, only itself; a draw adds itself to the images, with the state it was issued with. What a framebuffer
 * holds is read from the images that are attached to it when it is read.
 * The engine under test is the WebGL engine: the lazy clear must leave in every image what a clear issued at once leaves,
 * show to every read what it would have shown, and leave the context in the same state.
 */
/** What a framebuffer holds, by attachment point: the contents of the image, or of each layer of a multiview attachment */
type Held = Record<string, string[] | Record<string, string[]>>;

/** A texture, a renderbuffer or a framebuffer of the context */
interface IGLObject {
    id: number;
    kind: string;
}

/** What an attachment point of a framebuffer refers to */
interface IAttachment {
    /** The texture, the renderbuffer, or the drawing buffer of the canvas */
    object: IGLObject;
    /** The images of the object the attachment covers: one, or one per view (" level 1", " layer 0", " face 2"...) */
    images: string[];
    /** How the bound framebuffer is told in the calls, when a layer of an array is attached */
    label: string;
}

interface IFramebufferState {
    /** By attachment point: "color", "color1"..., "depth", "stencil" */
    attachments: Map<string, IAttachment>;
    /** The color attachment points the draws and the clears write, as drawBuffers set them */
    drawBuffers: string[];
}

/** A sampler uniform of the program a draw runs: the unit it is set to, and the target of that unit its type reads */
interface ISampler {
    unit: number;
    type: SamplerType;
}

type SamplerType = "2D" | "cube" | "2D array" | "3D";

/** A uniform of a program: its name, the type of a sampler, and its size (an array of samplers is named after its first element) */
interface IUniform {
    name: string;
    type: SamplerType;
    size?: number;
}

/** What the engine reads of an effect: the samplers by unit, and the program they were set up for */
interface IEffect {
    _samplerList: string[];
    _pipelineContext: WebGLPipelineContext;
    getUniform: (name: string) => WebGLUniformLocation;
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
    /** The contents of every image that was written, by the name of its texture or renderbuffer and by aspect, level and layer */
    contents: Record<string, string[]>;
    /** What the framebuffer of a render target (the canvas when null) holds: read from the images attached to it now */
    held: (target: RenderTargetWrapper | null) => Held;
    /** What each read saw */
    reads: string[];
    /** The clears, draws and framebuffer binds, in order */
    calls: string[];
    /** Issues a clear as a scene does for the target of a camera */
    clearLazily: (color?: Color4 | null, depth?: boolean, stencil?: boolean) => void;
    /** Draws into the bound framebuffer with a program whose sampler uniforms are the given ones: it samples nothing else */
    draw: (what?: string, samplers?: ISampler[]) => void;
    /** Samples a texture with a draw into the bound framebuffer */
    sample: (target: RenderTargetWrapper) => void;
    /** Samples a texture as a material does, with a draw into the bound framebuffer: the texture stays bound */
    sampleAsMaterial: (target: RenderTargetWrapper) => void;
    /** Draws with an effect that samples the texture bound to its unit, as a material that does not bind its texture again */
    drawWithBoundTexture: (samplers?: ISampler[]) => void;
    /**
     * Makes current an effect whose program declares the given uniforms, set up as Effect does once its program is linked
     * (_fillEffectInformation): the sampler list gives the unit of each sampler
     */
    useEffect: (uniforms: IUniform[], samplerList: string[]) => IEffect;
    /** Makes current another effect of the program of an effect, as a cached pipeline is set up for a new effect: its locations are its own */
    useEffectOf: (effect: IEffect, samplerList: string[]) => IEffect;
    /** How many times the engine asked the context for the type of a uniform */
    uniformQueries: () => number;
    /** Draws with the current effect: each sampler uniform of its program reads the unit the context holds for it */
    drawWithProgram: (what: string) => void;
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
    // the constants the engine combines or adds an index to, with their real values
    gl.NONE = 0;
    gl.COLOR_BUFFER_BIT = 0x4000;
    gl.DEPTH_BUFFER_BIT = 0x100;
    gl.STENCIL_BUFFER_BIT = 0x400;
    gl.BACK = 0x405;
    gl.TEXTURE_2D = 0xde1;
    gl.COLOR = 0x1800;
    gl.DEPTH = 0x1801;
    gl.STENCIL = 0x1802;
    gl.DEPTH_STENCIL = 0x84f9;
    gl.TEXTURE0 = 0x84c0;
    gl.TEXTURE_CUBE_MAP_POSITIVE_X = 0x8515;
    gl.READ_FRAMEBUFFER = 0x8ca8;
    gl.DRAW_FRAMEBUFFER = 0x8ca9;
    gl.COLOR_ATTACHMENT0 = 0x8ce0;
    gl.DEPTH_ATTACHMENT = 0x8d00;
    gl.STENCIL_ATTACHMENT = 0x8d20;
    gl.DEPTH_STENCIL_ATTACHMENT = 0x821a;
    gl.FRAMEBUFFER = 0x8d40;
    for (let index = 0; index < 16; index++) {
        gl[`COLOR_ATTACHMENT${index}`] = gl.COLOR_ATTACHMENT0 + index;
        gl[`TEXTURE${index}`] = gl.TEXTURE0 + index;
    }

    const contents: Record<string, string[]> = {};
    const reads: string[] = [];
    const calls: string[] = [];
    const names = new Map<unknown, string>();
    let nextId = 0;
    const createObject = (kind: string) => (): IGLObject => ({ id: ++nextId, kind });

    // The contents of the images, by the object they belong to: nothing but a write, or the deletion of the object, changes them
    const images = new Map<IGLObject, Map<string, string[]>>();
    const imageOf = (object: IGLObject, image: string): string[] | undefined => images.get(object)?.get(image);
    const imageToWrite = (object: IGLObject, image: string): string[] => {
        let ofObject = images.get(object);
        if (!ofObject) {
            images.set(object, (ofObject = new Map()));
        }
        let store = ofObject.get(image);
        if (!store) {
            ofObject.set(image, (store = []));
            const name = `${names.get(object) ?? `${object.kind} ${object.id}`} ${image}`;
            // two objects with the same name stay apart
            contents[name in contents ? `${name} (${object.kind} ${object.id})` : name] = store;
        }
        return store;
    };
    const everyImageOf = (object: IGLObject): string => JSON.stringify(Object.fromEntries(images.get(object) ?? []));

    // The canvas: its framebuffer has no object, and holds the buffers the context was created with
    const drawingBuffer: IGLObject = { id: 0, kind: "canvas" };
    names.set(drawingBuffer, "canvas");
    const canvasFramebuffer: IFramebufferState = {
        attachments: new Map(["color", "depth", "stencil"].map((point) => [point, { object: drawingBuffer, images: [point], label: "" }])),
        drawBuffers: ["color"],
    };
    // The state of each framebuffer object: its attachments and its draw buffers are its own (OpenGL ES 3.0, 4.4.1 and 4.2.1)
    const framebuffers = new Map<IGLObject, IFramebufferState>();
    const stateOf = (framebuffer: IGLObject | null): IFramebufferState => {
        if (!framebuffer) {
            return canvasFramebuffer;
        }
        let framebufferState = framebuffers.get(framebuffer);
        if (!framebufferState) {
            // a new framebuffer draws into its first color attachment
            framebuffers.set(framebuffer, (framebufferState = { attachments: new Map(), drawBuffers: ["color"] }));
        }
        return framebufferState;
    };

    const state = {
        // the framebuffers bound to DRAW_FRAMEBUFFER and to READ_FRAMEBUFFER: FRAMEBUFFER binds both
        drawFramebuffer: null as IGLObject | null,
        readFramebuffer: null as IGLObject | null,
        depthMask: true,
        colorMask: [true, true, true, true],
        stencilMask: 0xff,
        depthFunc: 0,
        scissor: false,
        scissorBox: "",
        rasterizerDiscard: false,
        dither: true,
        clearColor: "",
        clearDepth: 1,
        clearStencil: 0,
        renderbuffer: null as IGLObject | null,
        activeTexture: 0,
        // the texture bound to each target of each unit
        boundTextures: new Map<string, IGLObject>(),
        // the target each texture was first bound to: it is the only one the texture can be bound to
        textureTargets: new Map<unknown, number>(),
    };
    let label = "mesh";
    // the sampler uniforms of the program the next draw runs
    let samplers: ISampler[] = [];

    // A framebuffer is told by its color attachment: a framebuffer without a name (the one the engine reads a texture with), or
    // one that is given the texture of another, draws into the render target the texture belongs to
    const nameOf = (framebuffer: IGLObject | null): string => {
        const color = stateOf(framebuffer).attachments.get("color");
        const name = (color && names.get(color.object)) ?? names.get(framebuffer) ?? `framebuffer ${framebuffer?.id}`;
        return color?.label ? `${name} ${color.label}` : name;
    };
    // What a framebuffer holds: the images that are attached to it now, read where they are kept
    const held = (framebuffer: IGLObject | null): Held => {
        const result: Held = {};
        for (const [point, attachment] of stateOf(framebuffer).attachments) {
            if (attachment.images.length === 1) {
                result[point] = imageOf(attachment.object, attachment.images[0]) ?? [];
            } else {
                const views: Record<string, string[]> = (result[point] = {});
                for (const image of attachment.images) {
                    views[image] = imageOf(attachment.object, image) ?? [];
                }
            }
        }
        return result;
    };
    const where = () => (state.scissor ? ` in ${state.scissorBox}` : "");
    const writesColor = () => state.colorMask.some((channel) => channel);
    const colorMask = () => (state.colorMask.every((channel) => channel) ? "" : ` with color mask ${state.colorMask.join(",")}`);
    /** Writes an attachment of the draw framebuffer: nothing when the point has none; every view of a multiview attachment */
    const write = (point: string, entry: string, replace: boolean) => {
        const attachment = stateOf(state.drawFramebuffer).attachments.get(point);
        if (!attachment) {
            return;
        }
        for (const image of attachment.images) {
            const store = imageToWrite(attachment.object, image);
            if (replace) {
                store.length = 0;
            }
            store.push(entry);
        }
    };
    /** INVALID_FRAMEBUFFER_OPERATION: a framebuffer object without an attachment is not complete (OpenGL ES 3.0, 4.4.4) */
    const isComplete = (what: string): boolean => {
        if (state.drawFramebuffer && stateOf(state.drawFramebuffer).attachments.size === 0) {
            reads.push(`error: ${what} a framebuffer without attachments`);
            return false;
        }
        return true;
    };

    gl.createFramebuffer = createObject("framebuffer");
    gl.createTexture = createObject("texture");
    gl.createRenderbuffer = createObject("renderbuffer");
    gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
    // What is deleted cannot be bound anymore. A deleted texture or renderbuffer is detached from the bound framebuffers only, and
    // a deleted texture is unbound from every unit (OpenGL ES 3.0, 4.4.2.3 and 3.8.1); a deleted framebuffer is unbound (4.4.1).
    const deleted = new Set<unknown>();
    const detach = (object: IGLObject) => {
        for (const framebuffer of new Set([state.drawFramebuffer, state.readFramebuffer])) {
            if (framebuffer) {
                const attachments = stateOf(framebuffer).attachments;
                for (const [point, attachment] of attachments) {
                    if (attachment.object === object) {
                        attachments.delete(point);
                    }
                }
            }
        }
    };
    gl.deleteTexture = (texture: IGLObject | null) => {
        if (texture) {
            deleted.add(texture);
            detach(texture);
            for (const [binding, bound] of state.boundTextures) {
                if (bound === texture) {
                    state.boundTextures.delete(binding);
                }
            }
        }
    };
    gl.deleteRenderbuffer = (renderbuffer: IGLObject | null) => {
        if (renderbuffer) {
            deleted.add(renderbuffer);
            detach(renderbuffer);
            if (state.renderbuffer === renderbuffer) {
                state.renderbuffer = null;
            }
        }
    };
    gl.deleteFramebuffer = (framebuffer: IGLObject | null) => {
        if (framebuffer) {
            deleted.add(framebuffer);
            if (state.drawFramebuffer === framebuffer) {
                state.drawFramebuffer = null;
            }
            if (state.readFramebuffer === framebuffer) {
                state.readFramebuffer = null;
            }
        }
    };
    gl.bindFramebuffer = (target: number, framebuffer: IGLObject | null) => {
        if (deleted.has(framebuffer)) {
            reads.push("error: a deleted framebuffer is bound");
        }
        if (target !== gl.DRAW_FRAMEBUFFER) {
            state.readFramebuffer = framebuffer;
        }
        if (target !== gl.READ_FRAMEBUFFER && state.drawFramebuffer !== framebuffer) {
            state.drawFramebuffer = framebuffer;
            calls.push(`bind ${nameOf(framebuffer)}`);
        }
    };
    // The attachment points an attachment enum names: a depth and stencil attachment is both the depth and the stencil one
    const pointsOf = (attachment: number): string[] => {
        if (attachment === gl.DEPTH_STENCIL_ATTACHMENT) {
            return ["depth", "stencil"];
        }
        if (attachment === gl.DEPTH_ATTACHMENT || attachment === gl.STENCIL_ATTACHMENT) {
            return [attachment === gl.DEPTH_ATTACHMENT ? "depth" : "stencil"];
        }
        return [`color${attachment - gl.COLOR_ATTACHMENT0 || ""}`];
    };
    /** Attaches images of an object to the framebuffer bound to the target, or detaches what is attached when there is no object */
    const attach = (target: number, attachment: number, object: IGLObject | null, level: number, imagesOfLevel: string[], attachmentLabel = "") => {
        const framebuffer = target === gl.READ_FRAMEBUFFER ? state.readFramebuffer : state.drawFramebuffer;
        if (!framebuffer) {
            reads.push("error: the framebuffer of the canvas is given an attachment");
            return;
        }
        const attachments = stateOf(framebuffer).attachments;
        for (const point of pointsOf(attachment)) {
            if (object) {
                // each point keeps the aspect it writes: the depth and the stencil of one texture are two images
                const aspect = point.startsWith("color") ? "color" : point;
                attachments.set(point, { object, images: imagesOfLevel.map((image) => `${aspect}${level ? ` level ${level}` : ""}${image}`), label: attachmentLabel });
            } else {
                attachments.delete(point);
            }
        }
    };
    gl.framebufferTextureLayer = (target: number, attachment: number, texture: IGLObject | null, level: number, layer: number) => {
        attach(target, attachment, texture, level, [` layer ${layer}`], `layer ${layer}`);
    };
    gl.framebufferTexture2D = (target: number, attachment: number, textureTarget: number, texture: IGLObject | null, level: number) => {
        attach(target, attachment, texture, level, [textureTarget === gl.TEXTURE_2D ? "" : ` face ${textureTarget - gl.TEXTURE_CUBE_MAP_POSITIVE_X}`]);
    };
    gl.framebufferRenderbuffer = (target: number, attachment: number, _renderbufferTarget: number, renderbuffer: IGLObject | null) => {
        attach(target, attachment, renderbuffer, 0, [""]);
    };
    // OVR_multiview2: the texture arrays of a multiview render target are attached at every bind, a layer per view
    const attachViews = (target: number, attachment: number, texture: IGLObject | null, level: number, baseViewIndex: number, numViews: number) => {
        const views: string[] = [];
        for (let view = 0; view < numViews; view++) {
            views.push(` layer ${baseViewIndex + view}`);
        }
        attach(target, attachment, texture, level, views);
        if (attachment === gl.COLOR_ATTACHMENT0) {
            calls.push(`attach ${names.get(texture)}`);
        }
    };
    const multiview = {
        framebufferTextureMultiviewOVR: attachViews,
        framebufferTextureMultisampleMultiviewOVR: (
            target: number,
            attachment: number,
            texture: IGLObject | null,
            level: number,
            _samples: number,
            baseViewIndex: number,
            numViews: number
        ) => attachViews(target, attachment, texture, level, baseViewIndex, numViews),
    };
    gl.depthMask = (value: boolean) => (state.depthMask = value);
    gl.colorMask = (r: boolean, g: boolean, b: boolean, a: boolean) => (state.colorMask = [r, g, b, a]);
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
    // a clear replaces what the image holds, unless the scissor keeps it to a part of it
    const clearPoint = (point: string, value: string) => write(point, `cleared to ${value}${where()}`, !state.scissor);
    gl.clear = (mask: number) => {
        calls.push(`clear ${nameOf(state.drawFramebuffer)}`);
        // A deleted texture lives as long as a framebuffer that is not bound holds it (OpenGL ES 3.0, D.1.2): the clear is not an
        // error of the context, but the engine has no reason to clear a texture it released
        if (deleted.has(stateOf(state.drawFramebuffer).attachments.get("color")?.object)) {
            reads.push("error: a framebuffer without its texture is cleared");
        }
        // a clear is ignored when the rasterizer discards (OpenGL ES 3.0, 3.1)
        if (state.rasterizerDiscard || !isComplete("clear of")) {
            return;
        }
        if (mask & gl.COLOR_BUFFER_BIT && writesColor()) {
            for (const point of stateOf(state.drawFramebuffer).drawBuffers) {
                clearPoint(point, `${state.clearColor}${colorMask()}${state.dither ? "" : " without dithering"}`);
            }
        }
        if (mask & gl.DEPTH_BUFFER_BIT && state.depthMask) {
            clearPoint("depth", `${state.clearDepth}`);
        }
        if (mask & gl.STENCIL_BUFFER_BIT && state.stencilMask) {
            clearPoint("stencil", `${state.clearStencil} with mask ${state.stencilMask}`);
        }
    };
    // a clear of one buffer: of the draw buffer of an index, of the depth or of the stencil (OpenGL ES 3.0, 4.2.3)
    const clearBuffer = (buffer: number, index: number, values: ArrayLike<number>) => {
        const what = buffer === gl.COLOR ? "color" : buffer === gl.DEPTH ? "depth" : "stencil";
        calls.push(`clear ${what} of ${nameOf(state.drawFramebuffer)}`);
        if (state.rasterizerDiscard || !isComplete("clear of")) {
            return;
        }
        const value = Array.from(values).join(",");
        const point = `color${index || ""}`;
        if (buffer === gl.COLOR && writesColor() && stateOf(state.drawFramebuffer).drawBuffers.includes(point)) {
            clearPoint(point, `${value}${colorMask()}`);
        } else if (buffer === gl.DEPTH && state.depthMask) {
            clearPoint("depth", value);
        } else if (buffer === gl.STENCIL && state.stencilMask) {
            clearPoint("stencil", `${value} with mask ${state.stencilMask}`);
        }
    };
    gl.clearBufferfv = clearBuffer;
    gl.clearBufferiv = clearBuffer;
    gl.clearBufferuiv = clearBuffer;
    gl.clearBufferfi = (_buffer: number, _index: number, depth: number, stencil: number) => {
        calls.push(`clear depth and stencil of ${nameOf(state.drawFramebuffer)}`);
        if (state.rasterizerDiscard || !isComplete("clear of")) {
            return;
        }
        if (state.depthMask) {
            clearPoint("depth", `${depth}`);
        }
        if (state.stencilMask) {
            clearPoint("stencil", `${stencil} with mask ${state.stencilMask}`);
        }
    };
    // The draw buffers are a state of the bound draw framebuffer: buffer i is NONE, or the color attachment i (BACK for the canvas)
    gl.drawBuffers = (drawBuffers: number[]) => {
        const points: string[] = [];
        drawBuffers.forEach((drawBuffer, index) => {
            if (drawBuffer !== gl.NONE) {
                points.push(`color${index || ""}`);
            }
        });
        stateOf(state.drawFramebuffer).drawBuffers = points;
    };
    // What a draw samples: for each sampler uniform of its program, the texture bound to the target its type names, on the unit it
    // is set to. A texture bound to another target of that unit, or to a unit no sampler uses, is not read (OpenGL ES 3.0 and
    // GLSL ES 3.00, Samplers)
    const targetOf: Record<SamplerType, number> = { "2D": gl.TEXTURE_2D, cube: gl.TEXTURE_CUBE_MAP, "2D array": gl.TEXTURE_2D_ARRAY, "3D": gl.TEXTURE_3D };
    const sampledBy = (sampler: ISampler): IGLObject | undefined => state.boundTextures.get(`${String(sampler.unit).padStart(2, "0")} ${targetOf[sampler.type]}`);
    // The uniforms of a program, as the context lists them once it is linked: a sampler is a uniform whose type names the target it reads
    const typeOf: Record<SamplerType, number> = { "2D": gl.SAMPLER_2D, cube: gl.SAMPLER_CUBE, "2D array": gl.SAMPLER_2D_ARRAY, "3D": gl.SAMPLER_3D };
    let uniformQueries = 0;
    gl.getProgramParameter = (program: { uniforms?: IUniform[] } | null, parameter: number) =>
        parameter === gl.ACTIVE_UNIFORMS && program?.uniforms ? program.uniforms.length : null;
    gl.getActiveUniform = (program: { uniforms: IUniform[] }, index: number) => {
        uniformQueries++;
        const uniform = program.uniforms[index];
        return { name: uniform.size ? `${uniform.name}[0]` : uniform.name, type: typeOf[uniform.type], size: uniform.size ?? 1 };
    };
    // A new location at each call, as the browser returns: the value of a uniform is a state of its program, whatever the location
    // it is written through (OpenGL ES 3.0, 2.12.6), and it is 0 once the program is linked
    gl.getUniformLocation = (program: { uniforms?: IUniform[] } | null, name: string) => (program?.uniforms?.some((uniform) => uniform.name === name) ? { program, name } : null);
    const uniformValues = new Map<unknown, Record<string, number[]>>();
    const valuesOf = (program: unknown) => uniformValues.get(program) ?? uniformValues.set(program, {}).get(program)!;
    gl.uniform1i = (location: { program: unknown; name: string }, value: number) => {
        (valuesOf(location.program)[location.name] ||= [])[0] = value;
    };
    gl.uniform1iv = (location: { program: unknown; name: string }, values: ArrayLike<number>) => {
        const held = (valuesOf(location.program)[location.name] ||= []);
        Array.from(values).forEach((value, index) => (held[index] = value));
    };
    // the samplers of the program of the current effect, on the units the context holds for them
    const samplersOfProgram = (): ISampler[] => {
        const program = (engine as any)._currentEffect._pipelineContext.program as { uniforms: IUniform[] };
        return program.uniforms.flatMap((uniform) =>
            Array.from({ length: uniform.size ?? 1 }, (_, element) => ({ unit: valuesOf(program)[uniform.name]?.[element] ?? 0, type: uniform.type }))
        );
    };
    const drawn = () => {
        calls.push(`draw ${label} into ${nameOf(state.drawFramebuffer)}`);
        if (state.rasterizerDiscard || !isComplete("draw into")) {
            return;
        }
        // what the draw reads of the textures it samples: every image of each, where it is kept
        let sampled = "";
        const attachments = Array.from(stateOf(state.drawFramebuffer).attachments.values(), (attachment) => attachment.object);
        for (const sampler of samplers) {
            // INVALID_OPERATION: two samplers of different types on the same unit (OpenGL ES 3.0, Samplers)
            if (samplers.some((other) => other.unit === sampler.unit && other.type !== sampler.type)) {
                reads.push(`error: draw ${label} uses unit ${sampler.unit} with samplers of different types`);
            }
            const texture = sampledBy(sampler);
            if (!texture) {
                // a unit without a texture on the target of the sampler returns (0, 0, 0, 1)
                sampled += ` sampling nothing on unit ${sampler.unit}`;
                continue;
            }
            // a texture attached to the framebuffer the draw writes is a feedback loop, whose result is undefined (OpenGL ES 3.0, 4.4.3)
            if (attachments.includes(texture)) {
                reads.push(`error: draw ${label} samples ${names.get(texture) ?? "a texture"}, which is attached to the framebuffer it draws into`);
            }
            sampled += ` sampling ${names.get(texture) ?? `${texture.kind} ${texture.id}`}=${everyImageOf(texture)}`;
        }
        const what = `draw ${label}${where()} with depth function ${state.depthFunc}${sampled}`;
        if (writesColor()) {
            for (const point of stateOf(state.drawFramebuffer).drawBuffers) {
                write(point, `${what}${colorMask()}`, false);
            }
        }
        if (state.depthMask) {
            write("depth", what, false);
        }
        if (state.stencilMask) {
            write("stencil", `${what} with mask ${state.stencilMask}`, false);
        }
    };
    gl.drawElements = drawn;
    gl.drawArrays = drawn;
    gl.drawElementsInstanced = drawn;
    gl.drawArraysInstanced = drawn;
    gl.activeTexture = (unit: number) => (state.activeTexture = unit - gl.TEXTURE0);
    gl.bindTexture = (target: number, texture: IGLObject | null) => {
        // each unit has a binding per target
        const binding = `${String(state.activeTexture).padStart(2, "0")} ${target}`;
        if (texture) {
            // INVALID_OPERATION: a texture keeps the target it was first bound to (OpenGL ES 3.0, 3.8.1)
            const firstTarget = state.textureTargets.get(texture);
            if (firstTarget === undefined) {
                state.textureTargets.set(texture, target);
            } else if (firstTarget !== target) {
                reads.push(`error: ${names.get(texture) ?? "a texture"} is bound to another target than its own`);
            }
            if (deleted.has(texture)) {
                reads.push(`error: ${names.get(texture) ?? "a texture"} is bound after it was deleted`);
            }
            state.boundTextures.set(binding, texture);
        } else {
            state.boundTextures.delete(binding);
        }
    };
    // Allocating the storage of a renderbuffer, or of a level of a texture, leaves its contents undefined: what was written is lost
    // (OpenGL ES 3.0, 4.4.2.1 and 3.8.3)
    const allocate = (object: IGLObject | null | undefined, level?: number) => {
        for (const [image, store] of (object && images.get(object)) || []) {
            const levelOfImage = Number(/ level (\d+)/.exec(image)?.[1] ?? 0);
            if (level === undefined || level === levelOfImage) {
                store.length = 0;
                store.push("allocated");
            }
        }
    };
    const boundTexture = (target: number): IGLObject | undefined => {
        const face = target - gl.TEXTURE_CUBE_MAP_POSITIVE_X;
        return state.boundTextures.get(`${String(state.activeTexture).padStart(2, "0")} ${face >= 0 && face < 6 ? gl.TEXTURE_CUBE_MAP : target}`);
    };
    gl.bindRenderbuffer = (_target: number, renderbuffer: IGLObject | null) => (state.renderbuffer = renderbuffer);
    gl.renderbufferStorage = () => allocate(state.renderbuffer);
    gl.renderbufferStorageMultisample = () => allocate(state.renderbuffer);
    gl.texImage2D = (target: number, level: number) => allocate(boundTexture(target), level);
    gl.texImage3D = (target: number, level: number) => allocate(boundTexture(target), level);
    gl.texStorage2D = (target: number) => allocate(boundTexture(target));
    gl.texStorage3D = (target: number) => allocate(boundTexture(target));
    // a read sees what the read framebuffer holds
    gl.readPixels = () => {
        reads.push(`${nameOf(state.readFramebuffer)}: ${JSON.stringify(held(state.readFramebuffer))}`);
    };
    // A blit copies what the read framebuffer holds into the draw buffers of the draw framebuffer, and its depth and stencil
    gl.blitFramebuffer = (...args: number[]) => {
        calls.push("resolve");
        const mask = args[8];
        const source = held(state.readFramebuffer);
        const copy = (from: string, to: string) => {
            if (source[from]) {
                write(to, `copy of ${JSON.stringify(source[from])}${where()}`, !state.scissor);
            }
        };
        if (mask & gl.COLOR_BUFFER_BIT) {
            for (const point of stateOf(state.drawFramebuffer).drawBuffers) {
                copy("color", point);
            }
        }
        if (mask & gl.DEPTH_BUFFER_BIT) {
            copy("depth", "depth");
        }
        if (mask & gl.STENCIL_BUFFER_BIT) {
            copy("stencil", "stencil");
        }
    };
    gl.generateMipmap = (target: number) => {
        calls.push("generate mipmaps");
        const texture = boundTexture(target);
        if (texture) {
            reads.push(`mipmaps of ${names.get(texture) ?? `${texture.kind} ${texture.id}`}: ${everyImageOf(texture)}`);
        }
    };

    // resizing the canvas resets its drawing buffer
    let canvasWidth = canvas.width;
    Object.defineProperty(canvas, "width", {
        get: () => canvasWidth,
        set: (value: number) => {
            canvasWidth = value;
            for (const point of ["color", "depth", "stencil"]) {
                imageToWrite(drawingBuffer, point).length = 0;
            }
            imageToWrite(drawingBuffer, "color").push("reset");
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
    // what the creation of the render targets left in the images
    images.clear();
    for (const name in contents) {
        delete contents[name];
    }

    const useEffectOf = (pipelineContext: WebGLPipelineContext, samplerList: string[]): IEffect => {
        const locations: Record<string, unknown> = {};
        const effect = {
            _samplerList: samplerList,
            _pipelineContext: pipelineContext,
            getUniform: (name: string) => locations[name] as WebGLUniformLocation,
            bindUniformBlock: () => {},
        };
        pipelineContext._fillEffectInformation(effect as any, {}, samplerList.slice(), locations as any, samplerList, {}, [], []);
        (engine as any)._currentEffect = effect;
        return effect;
    };
    const useEffect = (uniforms: IUniform[], samplerList: string[]): IEffect => {
        const pipelineContext = new WebGLPipelineContext();
        pipelineContext.engine = engine;
        pipelineContext.program = { id: ++nextId, kind: "program", uniforms } as unknown as WebGLProgram;
        return useEffectOf(pipelineContext, samplerList);
    };

    const draw = (what = "mesh", uses: ISampler[] = []) => {
        label = what;
        samplers = uses;
        engine.drawElementsType(Constants.MATERIAL_TriangleFillMode, 0, 3);
        label = "mesh";
        samplers = [];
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
        held: (target) => held(target ? (target as any)._framebuffer : null),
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
            draw("sampler", [{ unit: 0, type: "2D" }]);
            engine._bindTexture(0, null, "sampler");
        },
        sampleAsMaterial: (target) => {
            engine._setTexture(0, new ThinTexture(target.texture));
            draw("material", [{ unit: 0, type: "2D" }]);
        },
        drawWithBoundTexture: (samplers = [{ unit: 0, type: "2D" }]) => {
            const count = Math.max(...samplers.map((sampler) => sampler.unit)) + 1;
            const samplerList = Array.from({ length: count }, (_, unit) => `sampler${unit}`);
            useEffect(
                samplerList.map((name, unit) => ({ name, type: samplers.find((sampler) => sampler.unit === unit)?.type ?? "2D" })),
                samplerList
            );
            draw("material again", samplers);
        },
        useEffect,
        useEffectOf: (effect, samplerList) => useEffectOf(effect._pipelineContext, samplerList),
        uniformQueries: () => uniformQueries,
        drawWithProgram: (what) => draw(what, samplersOfProgram()),
        aAlias,
        present: () => {
            reads.push(`presented: ${JSON.stringify(held(null))}`);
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
            // the texture is bound by a draw into another target: sampling it into its own is a feedback loop
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.sampleAsMaterial(c.a),
            (c) => c.engine.bindFramebuffer(c.a),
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
                c.draw("sampler", [{ unit: 0, type: "2D" }]);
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
            // the texture is bound by a draw into another target: sampling it into its own is a feedback loop
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.sampleAsMaterial(c.a),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.drawWithBoundTexture(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    // A unit keeps a texture per target: binding a texture to another target of the unit leaves the first one bound to its own
    // (OpenGL ES 3.0, 3.8.1), and a later draw whose sampler reads that target samples it without the engine binding it again
    "is sampled by another target as a 2D array, through a unit given a 2D texture since": {
        target: "views",
        steps: [
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(0, c.viewsAlias, "sampler"),
            (c) => c.draw("other", [{ unit: 0, type: "2D array" }]),
            (c) => c.engine.bindMultiviewFramebuffer(c.views),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(0, c.engine.emptyTexture, "other sampler"),
            (c) => c.drawWithBoundTexture([{ unit: 0, type: "2D array" }]),
            (c) => c.engine.bindMultiviewFramebuffer(c.views),
            (c) => c.draw(),
        ],
    },
    "is sampled by another target as a 2D texture, through a unit given a 2D array texture since": {
        target: "a",
        steps: [
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(0, c.a.texture, "sampler"),
            (c) => c.draw("other", [{ unit: 0, type: "2D" }]),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(0, c.engine.emptyTexture2DArray, "other sampler"),
            (c) => c.drawWithBoundTexture([{ unit: 0, type: "2D" }]),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    // The same bindings, with a sampler of another type: the draw reads the texture bound to the target its sampler names, which is not
    // an attachment of the target of the clear
    "is not sampled by another target through a unit that keeps a 2D array texture over it, with a 2D sampler": {
        target: "views",
        steps: [
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(0, c.viewsAlias, "sampler"),
            (c) => c.draw("other", [{ unit: 0, type: "2D array" }]),
            (c) => c.engine.bindMultiviewFramebuffer(c.views),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(0, c.engine.emptyTexture, "other sampler"),
            (c) => c.drawWithBoundTexture([{ unit: 0, type: "2D" }]),
            (c) => c.engine.bindMultiviewFramebuffer(c.views),
            (c) => c.draw(),
        ],
    },
    "is not sampled by another target through a unit that keeps its 2D texture, with a 2D array, a cube or a 3D sampler": {
        target: "a",
        steps: [
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(0, c.a.texture, "sampler"),
            (c) => c.draw("other", [{ unit: 0, type: "2D" }]),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.drawWithBoundTexture([{ unit: 0, type: "2D array" }]),
            (c) => c.drawWithBoundTexture([{ unit: 0, type: "cube" }]),
            (c) => c.drawWithBoundTexture([{ unit: 0, type: "3D" }]),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    // A sampler reads the unit its uniform is set to, which the engine (a texture array) or the application can change without binding a
    // texture: the sampler then reads the texture kept on that unit, here the texture of a (OpenGL ES 3.0, 2.12.6)
    "is sampled by another target through a sampler moved to the unit that keeps its texture": {
        target: "a",
        steps: [
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(2, c.a.texture, "sampler"),
            (c) => c.draw("other", [{ unit: 2, type: "2D" }]),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => {
                const uniforms: IUniform[] = [
                    { name: "array", type: "2D array", size: 2 },
                    { name: "sampler", type: "2D" },
                ];
                const effect = c.useEffect(uniforms, ["array", "sampler"]);
                c.engine.setIntArray(effect.getUniform("array"), new Int32Array([0, 1]));
                c.engine.setInt(effect.getUniform("sampler"), 3);
                c.drawWithProgram("material");
                const [freshLocation] = c.engine.getUniforms(effect._pipelineContext, ["sampler"]);
                expect(freshLocation).not.toBe(effect.getUniform("sampler"));
                expect(c.engine.setInt(freshLocation, 2)).toBe(true);
                c.drawWithProgram("material moved");
            },
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    // The array sampler on unit 1 and the 2D sampler on unit 0, the other way around from the sampler list: the 2D sampler reads the
    // texture of a, which stays bound to unit 0
    "is sampled by another target through a sampler set to the unit that keeps its texture, against the order of the sampler list": {
        target: "a",
        steps: [
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(0, c.a.texture, "sampler"),
            (c) => c.draw("other", [{ unit: 0, type: "2D" }]),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => {
                const uniforms: IUniform[] = [
                    { name: "array", type: "2D array" },
                    { name: "sampler", type: "2D" },
                ];
                const effect = c.useEffect(uniforms, ["array", "sampler"]);
                effect._pipelineContext.setInt("array", 1);
                effect._pipelineContext.setInt("sampler", 0);
                c.drawWithProgram("material");
            },
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    // Two effects share a program (a cached pipeline), each with locations of its own: what one sets is what the other's draw reads
    "is sampled by another target through a sampler that another effect of the same program sets to the unit that keeps its texture": {
        target: "a",
        steps: [
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.engine._bindTexture(1, c.a.texture, "sampler"),
            (c) => c.draw("other", [{ unit: 1, type: "2D" }]),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => {
                const uniforms: IUniform[] = [
                    { name: "cube", type: "cube" },
                    { name: "sampler", type: "2D" },
                ];
                const first = c.useEffect(uniforms, ["cube", "sampler"]);
                const second = c.useEffectOf(first, ["sampler", "cube"]);
                c.engine.setInt(first.getUniform("sampler"), 1);
                c.engine.setInt(first.getUniform("cube"), 2);
                (c.engine as any)._currentEffect = second;
                c.drawWithProgram("second material");
            },
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    // A resolve writes the textures of the multisampled render target: one shared with the target of the clear is written after the
    // clear, as with a clear issued at once
    "shares its texture with a multisampled render target resolved before the camera draws": {
        target: "a",
        steps: [
            (c) => c.engine.bindFramebuffer(c.multisampled),
            (c) => c.multisampled.setTexture(c.a.texture!, 0, false),
            (c) => c.draw("multisampled"),
            (c) => c.engine.unBindFramebuffer(c.multisampled),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.multisampled.resolveMSAATextures(),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.draw(),
        ],
    },
    "shares its texture with a multisampled render target resolved while it is bound": {
        target: "a",
        steps: [
            (c) => c.engine.bindFramebuffer(c.multisampled),
            (c) => c.multisampled.setTexture(c.a.texture!, 0, false),
            (c) => c.draw("multisampled"),
            (c) => c.engine.unBindFramebuffer(c.multisampled),
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.multisampled.resolveMSAATextures(),
            (c) => c.draw(),
        ],
    },
    // The blit of a resolve copies only the buffers its mask names (OpenGL ES 3.0, 4.3.3): a resolve of the depth and the stencil
    // does not write the color texture the render targets share
    "shares its texture with a multisampled render target whose depth and stencil only are resolved": {
        target: "a",
        steps: [
            (c) => c.engine.bindFramebuffer(c.multisampled),
            (c) => c.multisampled.setTexture(c.a.texture!, 0, false),
            (c) => c.draw("multisampled"),
            (c) => c.engine.unBindFramebuffer(c.multisampled),
            (c) => {
                c.multisampled.resolveMSAAColors = false;
                c.multisampled.resolveMSAADepth = c.multisampled.resolveMSAAStencil = true;
            },
            (c) => c.engine.bindFramebuffer(c.a),
            (c) => c.clearLazily(),
            (c) => c.engine.bindFramebuffer(c.b),
            (c) => c.draw("b"),
            (c) => c.multisampled.resolveMSAATextures(),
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
                c.draw("other", [{ unit: 0, type: "2D array" }]);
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
            // (the arrays are attached already: attaching them again would discard the depth the clear left, see bindMultiviewFramebuffer)
            "draw mesh into views",
        ]);
        expect(lazy.reads).toEqual([]);
    });

    // The alias is a 2D array texture: unbinding unit 0 with _bindTexture(0, null) unbinds its 2D target only, and the array stays
    // bound to unit 0. Only a program with a 2D array sampler on that unit reads it; the camera's draw, which has none, does not.
    it("shows the clear to the draw whose sampler reads the alias of a multiview color texture array, and to no draw without one", () => {
        const cleared = JSON.stringify({ "color layer 0": ["cleared to 0,0,1,1"], "color layer 1": ["cleared to 0,0,1,1"] });
        for (const lazy of [true, false]) {
            const { contents, reads } = RunScenario("is a multiview render target, and uses a texture that wraps its color texture array, sampled into another target first", lazy);

            expect(contents["b color"]).toEqual([`draw other with depth function 515 sampling views=${cleared}`]);
            for (const layer of ["layer 0", "layer 1"]) {
                expect(contents[`views color ${layer}`]).toEqual(["cleared to 0,0,1,1", "draw mesh with depth function 515"]);
            }
            // no feedback loop: the camera's draw does not sample the color texture array it draws into
            expect(reads).toEqual([]);
        }
    });

    it("keeps apart the depth and stencil of two multiview render targets over the same color texture array", () => {
        const name = "is a multiview render target, and uses another multiview render target over the same color texture array first";
        const kinds = (entries: string[]) => entries.map((entry) => entry.split(" ").slice(0, 2).join(" "));
        for (const lazy of [true, false]) {
            const { contents, calls } = RunScenario(name, lazy);

            expect(calls.filter((call) => call.startsWith("clear") || call.startsWith("draw"))).toEqual(["clear views", "draw other into views", "draw mesh into views"]);
            for (const layer of ["layer 0", "layer 1"]) {
                // both draws go to the shared color, on top of the clear
                expect(kinds(contents[`views color ${layer}`])).toEqual(["cleared to", "draw other", "draw mesh"]);
                // the other render target draws into its own depth and stencil, which the clear does not reach
                expect(kinds(contents[`views with the same color depth ${layer}`])).toEqual(["draw other"]);
                expect(kinds(contents[`views with the same color stencil ${layer}`])).toEqual(["draw other"]);
                expect(kinds(contents[`views depth ${layer}`])).toEqual(["cleared to", "draw mesh"]);
                expect(kinds(contents[`views stencil ${layer}`])).toEqual(["cleared to", "draw mesh"]);
            }
        }
    });

    // The attachments belong to each framebuffer object, and the contents to each layer of the texture arrays: attaching a depth
    // texture array to the auxiliary framebuffer changes neither what the camera's framebuffer refers to, nor what it holds.
    it("shows the clear to a read of the camera's framebuffer after an auxiliary render target over its color texture array is bound, and drawn into", () => {
        const kinds = (held: unknown) =>
            Object.fromEntries(Object.entries(held as Record<string, string[]>).map(([layer, entries]) => [layer, entries.map((entry) => entry.split(" ").slice(0, 2).join(" "))]));
        for (const lazy of [true, false]) {
            const context = CreateContext(lazy);
            context.engine.bindMultiviewFramebuffer(context.views);
            context.clearLazily();
            context.engine.bindMultiviewFramebuffer(context.sameColorViews);

            // the auxiliary framebuffer holds the cleared color, and a depth and a stencil of its own, which nothing wrote
            const cleared = { "color layer 0": ["cleared to"], "color layer 1": ["cleared to"] };
            expect(kinds(context.held(context.sameColorViews).color)).toEqual(cleared);
            expect(context.held(context.sameColorViews).depth).toEqual({ "depth layer 0": [], "depth layer 1": [] });
            expect(context.held(context.sameColorViews).stencil).toEqual({ "stencil layer 0": [], "stencil layer 1": [] });
            // the camera's framebuffer still holds the clear, in each of its attachments
            expect(kinds(context.held(context.views).color)).toEqual(cleared);
            expect(kinds(context.held(context.views).depth)).toEqual({ "depth layer 0": ["cleared to"], "depth layer 1": ["cleared to"] });
            expect(kinds(context.held(context.views).stencil)).toEqual({ "stencil layer 0": ["cleared to"], "stencil layer 1": ["cleared to"] });

            context.draw("other");

            // the draw of the auxiliary render target is on top of the clear in the shared color, and nowhere else in the camera's framebuffer
            const drawn = { "color layer 0": ["cleared to", "draw other"], "color layer 1": ["cleared to", "draw other"] };
            expect(kinds(context.held(context.views).color)).toEqual(drawn);
            expect(kinds(context.held(context.sameColorViews).color)).toEqual(drawn);
            expect(kinds(context.held(context.views).depth)).toEqual({ "depth layer 0": ["cleared to"], "depth layer 1": ["cleared to"] });
            expect(kinds(context.held(context.views).stencil)).toEqual({ "stencil layer 0": ["cleared to"], "stencil layer 1": ["cleared to"] });
            expect(kinds(context.held(context.sameColorViews).depth)).toEqual({ "depth layer 0": ["draw other"], "depth layer 1": ["draw other"] });
            expect(context.reads).toEqual([]);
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

    it("keeps the texture of each target of each unit in an array allocated once, and forgets a texture that is released", () => {
        const context = CreateContext(true);
        const engine = context.engine as any;
        const bound = engine._boundTexturesByTarget;
        // 16 units, 4 targets each
        expect(bound.length).toBe(64);
        engine._bindTexture(1, context.a.texture, "sampler");
        engine._bindTexture(1, engine.emptyTexture2DArray, "sampler");
        engine._bindTexture(1, engine.emptyCubeTexture, "sampler");
        // binding a texture to a target of a unit leaves the textures of the other targets bound
        expect(bound.slice(4, 8).filter((texture: unknown) => texture !== null)).toEqual([context.a.texture, engine.emptyCubeTexture, engine.emptyTexture2DArray]);
        expect(engine._boundTexturesByTarget).toBe(bound);

        const texture = context.a.texture!;
        context.a.dispose();
        expect(bound.includes(texture)).toBe(false);
        expect(engine._boundTexturesByTarget).toBe(bound);
    });

    it("keeps the clear recorded for a draw whose sampler reads another target of the unit that keeps an attachment of its target", () => {
        const views = RunScenario("is not sampled by another target through a unit that keeps a 2D array texture over it, with a 2D sampler", true);
        expect(views.calls.slice(-3)).toEqual(["bind views", "clear views", "draw mesh into views"]);

        const a = RunScenario("is not sampled by another target through a unit that keeps its 2D texture, with a 2D array, a cube or a 3D sampler", true);
        expect(a.calls.slice(-6)).toEqual(["draw material again into b", "draw material again into b", "draw material again into b", "bind a", "clear a", "draw mesh into a"]);

        // the sampler moved to the unit reads the texture kept there: the clear comes first
        const moved = RunScenario("is sampled by another target through a sampler moved to the unit that keeps its texture", true);
        expect(moved.calls.slice(-7)).toEqual(["draw material into b", "bind a", "clear a", "bind b", "draw material moved into b", "bind a", "draw mesh into a"]);
        // the units the sampler uniforms are set to, not the order of the sampler list, nor the effect whose locations set them
        for (const name of [
            "is sampled by another target through a sampler set to the unit that keeps its texture, against the order of the sampler list",
            "is sampled by another target through a sampler that another effect of the same program sets to the unit that keeps its texture",
        ]) {
            const lazy = RunScenario(name, true);
            expect(lazy.calls.slice(-6)).toEqual(["bind a", "clear a", "bind b", expect.stringMatching(/^draw (second )?material into b$/), "bind a", "draw mesh into a"]);
        }
    });

    it("captures the sampler uniforms when the program is set up, keeps their units as they are written, and asks nothing of the context at a draw", () => {
        const context = CreateContext(true);
        const engine = context.engine as any;
        context.engine.bindFramebuffer(context.a);
        context.clearLazily();
        context.engine.bindFramebuffer(context.b);
        const effect = context.useEffect(
            [
                { name: "array", type: "2D array", size: 2 },
                { name: "cube", type: "cube" },
                { name: "volume", type: "3D" },
            ],
            ["array", "cube", "volume"]
        );
        // the target of each, plus 4 for an array; the units are 0 once the program is linked
        expect(effect._pipelineContext._samplerTargets).toEqual([6, 1, 3]);
        expect(effect._pipelineContext._samplerUnits).toEqual([0, 0, 0]);
        const queries = context.uniformQueries();
        const targets = effect._pipelineContext._samplerTargets;
        const units = effect._pipelineContext._samplerUnits;
        for (let frame = 0; frame < 4; frame++) {
            context.draw("material");
        }
        expect(engine._lazyClearPending).toBe(true);
        expect(context.uniformQueries()).toBe(queries);

        // another effect of the program, with a sampler list in another order: the units are the program's, written through either
        context.engine.setInt(effect.getUniform("cube"), 5);
        const other = context.useEffectOf(effect, ["volume", "cube", "array"]);
        context.engine.setInt(other.getUniform("volume"), 7);
        context.engine.setIntArray(other.getUniform("array"), new Int32Array([3, 4]));
        expect(units).toEqual([-1, 5, 7]);
        expect(effect._pipelineContext._samplerTargets).toBe(targets);
        expect(targets).toEqual([6, 1, 3]);
        expect(effect._pipelineContext._samplerUnits).toBe(units);
    });

    it("resolves the depth and the stencil of a render target without issuing the clear of a target it shares only its color with", () => {
        const lazy = RunScenario("shares its texture with a multisampled render target whose depth and stencil only are resolved", true);
        // the multisampled framebuffer is read and the framebuffer over the texture of a is drawn into: the clear of a comes after
        expect(lazy.calls.slice(-7)).toEqual(["bind multisampled (multisampled)", "bind a", "resolve", "bind b", "bind a", "clear a", "draw mesh into a"]);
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
