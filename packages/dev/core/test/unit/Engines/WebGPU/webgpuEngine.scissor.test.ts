import { describe, expect, it } from "vitest";
import { Constants } from "core/Engines/constants";
import { WebGPUBundleList } from "core/Engines/WebGPU/webgpuBundleList";
import { WebGPUDrawContext } from "core/Engines/WebGPU/webgpuDrawContext";
import { WebGPUSnapshotRendering } from "core/Engines/WebGPU/webgpuSnapshotRendering";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { type Nullable } from "core/types";

/**
 * The frames are rendered with the code of WebGPUEngine that starts and ends the render passes, binds the render targets, draws, clears
 * and records a snapshot, on a device that does with a scissor rectangle what WebGPU does: a render pass starts on its whole
 * attachment, keeps the last rectangle set, rejects one that its attachment does not contain, and runs the render bundles with the
 * rectangle it has when it runs them. What is asserted is the rectangle each draw and each clear ran with, in every rendering mode.
 */

interface IFrame {
    /** the scissor rectangle each draw, and each clear drawn in a render pass, ran with: "x,y,width,height of <attachment extent>" */
    clips: { [name: string]: string };
    /** what the validation of WebGPU rejects */
    errors: string[];
    /** the number of scissor commands the render passes got */
    scissorCommands: number;
    /** the number of render passes that cleared their color attachment when they started */
    colorLoadClears: number;
    /** the number of render passes */
    passes: number;
}

interface IFakeTexture {
    width: number;
    height: number;
    format: string;
    createView: (descriptor?: { baseMipLevel?: number }) => { texture: IFakeTexture; mipLevel: number };
}

function CreateTexture(width: number, height: number, format = "rgba8unorm"): IFakeTexture {
    const texture: IFakeTexture = { width, height, format, createView: (descriptor) => ({ texture, mipLevel: descriptor?.baseMipLevel ?? 0 }) };
    return texture;
}

class FakeBundleEncoder {
    private _pipeline: { name: string };
    private readonly _draws: string[] = [];

    public setPipeline(pipeline: { name: string }): void {
        this._pipeline = pipeline;
    }
    public setIndexBuffer(): void {}
    public setVertexBuffer(): void {}
    public setBindGroup(): void {}
    public drawIndexed(): void {
        this._draws.push(this._pipeline.name);
    }
    public finish(): { draws: string[] } {
        return { draws: this._draws };
    }
}

class FakeRenderPass {
    private _pipeline: { name: string };
    private _scissor: number[];

    public constructor(
        private readonly _frame: IFrame,
        private readonly _width: number,
        private readonly _height: number
    ) {
        this._scissor = [0, 0, _width, _height];
    }

    public setScissorRect(...coordinates: number[]): void {
        this._frame.scissorCommands++;
        // GPUIntegerCoordinate is an [EnforceRange] unsigned long: the integer part of the number is taken
        const [x, y, width, height] = coordinates.map(Math.trunc);
        if (!(x >= 0 && y >= 0 && width >= 0 && height >= 0)) {
            throw new TypeError(`setScissorRect(${coordinates.join(", ")}): value is outside the range of unsigned long`);
        }
        if (x + width > this._width || y + height > this._height) {
            this._frame.errors.push(`scissor ${x},${y},${width},${height} is not contained in the ${this._width}x${this._height} attachment`);
            return;
        }
        this._scissor = [x, y, width, height];
    }
    public executeBundles(bundles: Array<{ draws: string[] }>): void {
        for (const bundle of bundles) {
            for (const name of bundle.draws) {
                this.ran(name);
            }
        }
    }
    public setPipeline(pipeline: { name: string }): void {
        this._pipeline = pipeline;
    }
    public drawIndexed(): void {
        this.ran(this._pipeline.name);
    }
    public ran(name: string): void {
        this._frame.clips[name] = `${this._scissor.join(",")} of ${this._width}x${this._height}`;
    }
    public setViewport(): void {}
    public setStencilReference(): void {}
    public setIndexBuffer(): void {}
    public setVertexBuffer(): void {}
    public setBindGroup(): void {}
    public end(): void {}
}

interface ITargetOptions {
    width: number;
    height: number;
    samples?: number;
    /** the number of textures of a multi render target */
    textureCount?: number;
    integer?: boolean;
    /** the size of the textures, when the wrapper is created on existing textures of another size (the colorAttachment option) */
    textureWidth?: number;
    textureHeight?: number;
    /** the target has a depth texture and no color texture */
    depthOnly?: boolean;
}

interface IRenderingGroup {
    /** what an observer of onBeforeRenderingGroupObservable does */
    before?: () => void;
    /** the group clears the depth and stencil buffers before it draws, as a group does by default */
    clear?: boolean;
    draw?: () => void;
    /** what an observer of onAfterRenderingGroupObservable does */
    after?: () => void;
}

interface IMode {
    name: string;
    compatibilityMode: boolean;
    snapshot?: number;
}

const Modes: IMode[] = [
    { name: "in the render pass (compatibility mode)", compatibilityMode: true },
    { name: "in the bundle list", compatibilityMode: false },
    { name: "in a standard snapshot, compatibility mode", compatibilityMode: true, snapshot: Constants.SNAPSHOTRENDERING_STANDARD },
    { name: "in a fast snapshot, compatibility mode", compatibilityMode: true, snapshot: Constants.SNAPSHOTRENDERING_FAST },
    { name: "in a standard snapshot, bundle list", compatibilityMode: false, snapshot: Constants.SNAPSHOTRENDERING_STANDARD },
    { name: "in a fast snapshot, bundle list", compatibilityMode: false, snapshot: Constants.SNAPSHOTRENDERING_FAST },
];

function CreateHarness(mode: IMode) {
    const canvas = { width: 400, height: 300 };
    let frame: IFrame;
    let drawName = "";
    let clearCount = 0;
    const targets: { [name: string]: any } = {};

    const bundleList = new WebGPUBundleList({ createRenderBundleEncoder: () => new FakeBundleEncoder() } as unknown as GPUDevice);
    const engine = Object.create(WebGPUEngine.prototype);
    const snapshot = new WebGPUSnapshotRendering(engine, mode.snapshot ?? Constants.SNAPSHOTRENDERING_STANDARD, bundleList);

    const beginRenderPass = (descriptor: any) => {
        // a render pass without a color attachment has the extent of its depth attachment
        const attachment = descriptor.colorAttachments.find((colorAttachment: unknown) => colorAttachment) ?? descriptor.depthStencilAttachment;
        const view = attachment.resolveTarget ?? attachment.view;
        frame.passes++;
        if (attachment.loadOp === "clear") {
            frame.colorLoadClears++;
        }
        // the extent of a mip level, as WebGPU computes it
        return new FakeRenderPass(frame, Math.max(1, view.texture.width >> view.mipLevel), Math.max(1, view.texture.height >> view.mipLevel));
    };

    // what the constructor and the field initializers of the engine set up (Object.create runs neither)
    Object.assign(engine, {
        _compatibilityMode: mode.compatibilityMode,
        _renderingCanvas: canvas,
        _options: { antialias: false },
        _currentRenderTarget: null,
        _currentRenderPass: null,
        _device: { createRenderBundleEncoder: () => new FakeBundleEncoder() },
        _context: { getCurrentTexture: () => CreateTexture(canvas.width, canvas.height, "bgra8unorm") },
        _renderEncoder: { beginRenderPass },
        _bundleList: bundleList,
        _snapshotRendering: snapshot,
        // the main attachments are created for the size the canvas has when the engine is resized
        _mainTextureExtends: { width: canvas.width, height: canvas.height, depthOrArrayLayers: 1 },
        _mainRenderPassWrapper: {
            renderPassDescriptor: { colorAttachments: [{}], depthStencilAttachment: {} },
            colorAttachmentViewDescriptor: null,
            colorAttachmentDepthSlice: undefined,
            depthAttachmentViewDescriptor: null,
            colorAttachmentGPUTextures: [{ format: "bgra8unorm", set: () => {} }],
            depthTextureFormat: "depth24plus-stencil8",
        },
        _rttRenderPassWrapper: {
            renderPassDescriptor: null,
            colorAttachmentViewDescriptor: null,
            colorAttachmentDepthSlice: undefined,
            depthAttachmentViewDescriptor: null,
            colorAttachmentGPUTextures: [],
            depthTextureFormat: undefined,
        },
        _cacheTextureViews: { getView: (texture: IFakeTexture, descriptor: { baseMipLevel?: number }) => texture.createView(descriptor) },
        _cacheRenderPipeline: {
            setColorFormat: () => {},
            setDepthStencilFormat: () => {},
            setMRT: () => {},
            setMRTAttachments: () => {},
            getRenderPipeline: () => ({ name: drawName }),
            vertexBuffers: [],
            colorFormats: ["bgra8unorm"],
            indexBuffer: null,
        },
        _cacheBindGroups: { getBindGroups: () => [] },
        // a clear drawn in a render pass: encoded at once in the pass given, or else returned as a render bundle
        _clearQuad: {
            setColorFormat: () => {},
            setDepthStencilFormat: () => {},
            setMRTAttachments: () => {},
            clear: (renderPass: FakeRenderPass | null) => {
                const name = clearCount++ ? `clear ${clearCount}` : "clear";
                if (renderPass) {
                    renderPass.ran(name);
                    return null;
                }
                return { draws: [name] };
            },
        },
        _timestampQuery: { startPass: () => {}, endPass: () => {} },
        _timestampIndex: 0,
        _internalFrameCounter: 0,
        _frameId: 0,
        _viewportCached: { x: 0, y: 0, z: 0, w: 0 },
        _viewportsCurrent: { x: 0, y: 0, w: 0, h: 0 },
        _scissorCached: { x: 0, y: 0, z: 0, w: 0 },
        _scissorsCurrent: { x: 0, y: 0, w: 0, h: 0 },
        _blendColorsCurrent: [null, null, null, null],
        _stencilStateComposer: { enabled: false, funcRef: 0 },
        _alphaState: { alphaBlend: false },
        _mrtAttachments: [],
        _mainPassSampleCount: 1,
        _colorWriteLocal: true,
        _counters: { numBundleCreationNonCompatMode: 0, numBundleReuseNonCompatMode: 0 },
        _currentEffect: { _pipelineContext: { uniformBuffer: null } },
        _currentDrawContext: {
            setVertexPulling: () => {},
            isDirty: () => false,
            _invalidateFastBundles: WebGPUDrawContext.prototype._invalidateFastBundles,
            indirectDrawBuffer: null,
        },
        _currentMaterialContext: { useVertexPulling: false, updateId: 0, isDirty: false, forceBindGroupCreation: false, hasFloatOrDepthTextures: false, textureState: 0 },
        _currentVertexBuffers: {},
        _currentOverrideVertexBuffers: null,
        _currentIndexBuffer: { underlyingResource: {}, is32Bits: false },
        applyStates: () => {},
        bindUniformBufferBase: () => {},
        wipeCaches: () => {},
        _reportDrawCall: () => {},
    });
    engine.disableScissor();
    engine._resetRenderPassStates();

    function renderFrame(body: () => void): IFrame {
        frame = { clips: {}, errors: [], scissorCommands: 0, colorLoadClears: 0, passes: 0 };
        clearCount = 0;
        canvas.width = 400;
        canvas.height = 300;
        try {
            body();
        } finally {
            // as endFrame() does
            engine._endCurrentRenderPass();
            snapshot.endFrame();
            bundleList.reset();
            engine.disableScissor();
        }
        return frame;
    }

    return {
        engine,
        canvas,
        snapshot,
        renderFrame,
        draw(name: string): void {
            drawName = name;
            engine.drawElementsType(0, 0, 3);
        },
        /**
         * Renders the rendering groups as RenderingManager.render does
         * @param groups the groups that are not empty
         */
        renderGroups(groups: IRenderingGroup[]): void {
            const fast = engine.snapshotRendering && engine.snapshotRenderingMode === Constants.SNAPSHOTRENDERING_FAST;
            if (fast) {
                engine._issueRenderingGroupClearsAgain();
            }
            engine._beginRenderingGroups();
            if (!fast) {
                // the groups of a fast snapshot frame are empty: their observers are not called
                for (const group of groups) {
                    group.before?.();
                    if (group.clear) {
                        engine._clearBetweenRenderingGroups(true, true);
                    }
                    group.draw?.();
                    group.after?.();
                }
            }
            engine._endRenderingGroups();
        },
        target(name: string, options: ITargetOptions): any {
            if (!targets[name]) {
                const samples = options.samples ?? 1;
                const textureWidth = options.textureWidth ?? options.width;
                const textureHeight = options.textureHeight ?? options.height;
                const createInternalTexture = (format: number, gpuFormat: string) => {
                    const texture = CreateTexture(textureWidth, textureHeight, gpuFormat);
                    const msaaTexture = CreateTexture(textureWidth, textureHeight, gpuFormat);
                    return {
                        format,
                        type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
                        generateMipMaps: false,
                        _hardwareTexture: { underlyingResource: texture, format: texture.format, getMSAATexture: () => msaaTexture },
                    };
                };
                const textures = Array.from({ length: options.depthOnly ? 0 : (options.textureCount ?? 1) }, () =>
                    createInternalTexture(options.integer ? Constants.TEXTUREFORMAT_RGBA_INTEGER : Constants.TEXTUREFORMAT_RGBA, "rgba8unorm")
                );
                const isMulti = options.textureCount !== undefined;
                targets[name] = {
                    label: name,
                    width: options.width,
                    height: options.height,
                    samples,
                    _samples: samples,
                    isMulti,
                    texture: textures[0] ?? null,
                    textures,
                    _attachments: isMulti ? textures.map(() => ({})) : null,
                    _defaultAttachments: textures.map((_texture, index) => index + 1),
                    getBaseArrayLayer: () => 0,
                    _depthStencilTexture: options.depthOnly ? createInternalTexture(Constants.TEXTUREFORMAT_DEPTH32_FLOAT, "depth32float") : null,
                    resolveMSAAColors: true,
                };
            }
            return targets[name];
        },
    };
}

type Harness = ReturnType<typeof CreateHarness>;

interface IScenario {
    name: string;
    frame: (harness: Harness) => void;
    clips: { [name: string]: string };
    /** the number of scissor commands, when it is the same in every mode */
    scissorCommands?: number;
    /** the number of render passes that clear their color attachment when they start, when it is asserted */
    colorLoadClears?: number;
}

const Black = { r: 0, g: 0, b: 0, a: 1 };

// The render targets the scissor is restored on: the extent of their render pass is not the one of the canvas (400x300)
const Targets: Array<{ name: string; options: ITargetOptions; lodLevel?: number; layer?: number; extent: string }> = [
    { name: "a 64x64 target", options: { width: 64, height: 64 }, extent: "64x64" },
    { name: "mip level 2 of a 64x64 target", options: { width: 64, height: 64 }, lodLevel: 2, extent: "16x16" },
    { name: "mip level 3 of a 35x7 target", options: { width: 35, height: 7 }, lodLevel: 3, extent: "4x1" },
    { name: "a 64x64 target with 4 samples", options: { width: 64, height: 64, samples: 4 }, extent: "64x64" },
    { name: "a 32x16 multi render target", options: { width: 32, height: 16, textureCount: 2 }, extent: "32x16" },
    { name: "layer 1, mip level 1 of a 48x24 target", options: { width: 48, height: 24 }, lodLevel: 1, layer: 1, extent: "24x12" },
    { name: "a 512x512 target, larger than the canvas", options: { width: 512, height: 512 }, extent: "512x512" },
    // the extent is the one of the texture the render pass renders to, which a wrapper created on an existing texture does not give
    { name: "a 128x128 wrapper on a 64x64 texture", options: { width: 128, height: 128, textureWidth: 64, textureHeight: 64 }, extent: "64x64" },
    { name: "a 16x16 wrapper on a 64x48 texture", options: { width: 16, height: 16, textureWidth: 64, textureHeight: 48 }, extent: "64x48" },
    { name: "mip level 2 of a 128x128 wrapper on a 64x64 texture", options: { width: 128, height: 128, textureWidth: 64, textureHeight: 64 }, lodLevel: 2, extent: "16x16" },
    {
        name: "a 128x128 wrapper on a 64x64 texture with 4 samples",
        options: { width: 128, height: 128, textureWidth: 64, textureHeight: 64, samples: 4 },
        extent: "64x64",
    },
    {
        name: "a 128x128 multi render target wrapper on 32x16 textures",
        options: { width: 128, height: 128, textureWidth: 32, textureHeight: 16, textureCount: 2 },
        extent: "32x16",
    },
    { name: "a 64x32 target with a depth texture only", options: { width: 64, height: 32, depthOnly: true }, extent: "64x32" },
    {
        name: "a 128x128 wrapper with a 64x32 depth texture only",
        options: { width: 128, height: 128, textureWidth: 64, textureHeight: 32, depthOnly: true },
        extent: "64x32",
    },
];

const Scenarios: IScenario[] = [
    {
        name: "sets no scissor in a frame that never enables it",
        frame: (h) => {
            const target = h.target("target", { width: 64, height: 64 });
            h.engine.clear(Black, true, true, true);
            h.draw("canvas");
            h.engine.bindFramebuffer(target);
            h.engine.clear(Black, true, true, true);
            h.draw("target");
            h.engine.unBindFramebuffer(target);
            h.engine.disableScissor();
            h.draw("canvas again");
        },
        clips: { canvas: "0,0,400,300 of 400x300", target: "0,0,64,64 of 64x64", "canvas again": "0,0,400,300 of 400x300" },
        scissorCommands: 0,
    },
    {
        name: "draws on the whole canvas again once the scissor is disabled",
        frame: (h) => {
            h.draw("before");
            h.engine.enableScissor(1, 1, 3, 2);
            h.draw("clipped");
            h.engine.disableScissor();
            h.draw("restored");
            h.draw("next");
        },
        clips: { before: "0,0,400,300 of 400x300", clipped: "1,297,3,2 of 400x300", restored: "0,0,400,300 of 400x300", next: "0,0,400,300 of 400x300" },
        scissorCommands: 2,
    },
    {
        name: "sets the rectangle again in each render pass, and none once it is disabled",
        frame: (h) => {
            const target = h.target("target", { width: 64, height: 64 });
            h.engine.enableScissor(1, 1, 3, 2);
            h.draw("canvas");
            h.engine.bindFramebuffer(target);
            h.draw("target");
            h.engine.unBindFramebuffer(target);
            h.draw("canvas again");
            h.engine.disableScissor();
            h.engine.bindFramebuffer(target);
            h.draw("target, disabled");
            h.engine.unBindFramebuffer(target);
            h.draw("canvas, disabled");
        },
        clips: {
            canvas: "1,297,3,2 of 400x300",
            target: "1,1,3,2 of 64x64",
            "canvas again": "1,297,3,2 of 400x300",
            "target, disabled": "0,0,64,64 of 64x64",
            "canvas, disabled": "0,0,400,300 of 400x300",
        },
        scissorCommands: 3,
    },
    {
        name: "keeps the rectangle of each rendering group when a group clears with another rectangle",
        frame: (h) => {
            h.engine.clear(Black, true, true, true);
            h.renderGroups([
                { before: () => h.engine.enableScissor(10, 20, 100, 50), draw: () => h.draw("group 0") },
                { before: () => h.engine.enableScissor(200, 100, 40, 30), clear: true, draw: () => h.draw("group 1"), after: () => h.engine.disableScissor() },
            ]);
        },
        clips: { "group 0": "10,230,100,50 of 400x300", clear: "200,170,40,30 of 400x300", "group 1": "200,170,40,30 of 400x300" },
    },
    {
        name: "keeps the draws around a clear with a scissor on the whole canvas",
        frame: (h) => {
            h.engine.clear(Black, true, true, true);
            h.renderGroups([
                { draw: () => h.draw("group 0") },
                {
                    before: () => h.engine.enableScissor(200, 100, 40, 30),
                    clear: true,
                    draw: () => {
                        h.engine.disableScissor();
                        h.draw("group 1");
                    },
                },
            ]);
        },
        clips: { "group 0": "0,0,400,300 of 400x300", clear: "200,170,40,30 of 400x300", "group 1": "0,0,400,300 of 400x300" },
    },
    {
        name: "keeps the rectangle of the draws when the application clears with another one",
        frame: (h) => {
            h.engine.enableScissor(10, 20, 100, 50);
            h.draw("first");
            h.engine.enableScissor(200, 100, 40, 30);
            h.engine.clear(Black, true, true, true);
            h.engine.enableScissor(10, 20, 100, 50);
            h.draw("second");
            h.engine.enableScissor(200, 100, 40, 30);
            h.draw("third");
        },
        clips: { first: "10,230,100,50 of 400x300", clear: "200,170,40,30 of 400x300", second: "10,230,100,50 of 400x300", third: "200,170,40,30 of 400x300" },
    },
    {
        name: "restores the size the canvas had when the render pass started, after the canvas got smaller",
        frame: (h) => {
            h.engine.enableScissor(1, 1, 3, 2);
            h.draw("clipped");
            h.canvas.width = 200;
            h.canvas.height = 100;
            h.engine.disableScissor();
            h.draw("restored");
        },
        clips: { clipped: "1,297,3,2 of 400x300", restored: "0,0,400,300 of 400x300" },
    },
    {
        name: "restores the size the canvas had when the render pass started, after the canvas got larger",
        frame: (h) => {
            h.engine.enableScissor(1, 1, 3, 2);
            h.draw("clipped");
            h.canvas.width = 800;
            h.canvas.height = 600;
            h.engine.disableScissor();
            h.draw("restored");
            h.engine.enableScissor(1, 1, 3, 2);
            h.draw("clipped again");
        },
        clips: { clipped: "1,297,3,2 of 400x300", restored: "0,0,400,300 of 400x300", "clipped again": "1,297,3,2 of 400x300" },
    },
    {
        name: "clears nothing with an empty rectangle, on an integer render target as well",
        frame: (h) => {
            const target = h.target("integer", { width: 64, height: 64, integer: true });
            h.engine.bindFramebuffer(target);
            h.engine.enableScissor(0, 0, 0, 0);
            h.engine.clear(Black, true, true, true);
            h.draw("in target");
            h.engine.unBindFramebuffer(target);
            h.engine.enableScissor(4, 4, 5, 0);
            h.engine.clear(Black, true, true, true);
            h.draw("zero height");
            h.engine.enableScissor(4, 4, 0, 5);
            h.engine.clear(Black, true, true, true);
            h.draw("zero width");
        },
        // no clear is drawn, and no render pass clears when it starts
        clips: { "in target": "0,0,0,0 of 64x64", "zero height": "4,296,5,0 of 400x300", "zero width": "4,291,0,5 of 400x300" },
        colorLoadClears: 0,
    },
    {
        name: "clears nothing between two rendering groups with an empty rectangle",
        frame: (h) => {
            h.renderGroups([
                { draw: () => h.draw("group 0") },
                {
                    before: () => h.engine.enableScissor(0, 0, 0, 0),
                    clear: true,
                    draw: () => {
                        h.engine.disableScissor();
                        h.draw("group 1");
                    },
                },
            ]);
        },
        clips: { "group 0": "0,0,400,300 of 400x300", "group 1": "0,0,400,300 of 400x300" },
        colorLoadClears: 0,
    },
    {
        name: "tells an empty rectangle from a disabled scissor",
        frame: (h) => {
            const target = h.target("target", { width: 64, height: 64 });
            h.engine.bindFramebuffer(target);
            h.engine.enableScissor(0, 0, 0, 0);
            h.draw("empty");
            h.engine.unBindFramebuffer(target);
            h.engine.disableScissor();
            h.engine.bindFramebuffer(target);
            h.draw("disabled");
            h.engine.unBindFramebuffer(target);
        },
        clips: { empty: "0,0,0,0 of 64x64", disabled: "0,0,64,64 of 64x64" },
        scissorCommands: 1,
    },
    ...Targets.flatMap((target): IScenario[] => [
        {
            name: `restores the extent of ${target.name}`,
            frame: (h) => {
                const wrapper = h.target(target.name, target.options);
                h.engine.bindFramebuffer(wrapper, 0, undefined, undefined, true, target.lodLevel, target.layer);
                h.engine.enableScissor(0, 0, 2, 1);
                h.draw("clipped");
                h.engine.disableScissor();
                h.draw("restored");
                h.engine.unBindFramebuffer(wrapper, true);
            },
            clips: { clipped: `0,0,2,1 of ${target.extent}`, restored: `0,0,${target.extent.replace("x", ",")} of ${target.extent}` },
        },
        {
            name: `restores the extent of ${target.name} after a clear with a scissor, without a draw in between`,
            frame: (h) => {
                const wrapper = h.target(target.name, target.options);
                h.engine.bindFramebuffer(wrapper, 0, undefined, undefined, true, target.lodLevel, target.layer);
                h.engine.enableScissor(0, 0, 2, 1);
                h.engine.clear(Black, true, true, true);
                h.engine.disableScissor();
                h.draw("restored");
                h.engine.unBindFramebuffer(wrapper, true);
            },
            clips: { clear: `0,0,2,1 of ${target.extent}`, restored: `0,0,${target.extent.replace("x", ",")} of ${target.extent}` },
        },
        {
            // unBindFramebuffer() sets the current render target to null for the callback, in the open render pass of the target
            name: `restores the extent of ${target.name} in the callback of unBindFramebuffer`,
            frame: (h) => {
                const wrapper = h.target(target.name, target.options);
                h.engine.bindFramebuffer(wrapper, 0, undefined, undefined, true, target.lodLevel, target.layer);
                h.engine.enableScissor(0, 0, 2, 1);
                h.draw("clipped");
                h.engine.unBindFramebuffer(wrapper, true, () => {
                    h.engine.disableScissor();
                    h.draw("restored");
                });
            },
            clips: { clipped: `0,0,2,1 of ${target.extent}`, restored: `0,0,${target.extent.replace("x", ",")} of ${target.extent}` },
        },
        {
            name: `keeps a rectangle and a clear inside ${target.name} in the callback of unBindFramebuffer`,
            frame: (h) => {
                const wrapper = h.target(target.name, target.options);
                h.engine.bindFramebuffer(wrapper, 0, undefined, undefined, true, target.lodLevel, target.layer);
                h.draw("whole");
                h.engine.unBindFramebuffer(wrapper, true, () => {
                    h.engine.enableScissor(0, 0, 2, 1);
                    h.engine.clear(null, false, true, false);
                    h.draw("clipped");
                });
            },
            // as in the rest of the render pass of the target: from the top of the attachment
            clips: { whole: `0,0,${target.extent.replace("x", ",")} of ${target.extent}`, clear: `0,0,2,1 of ${target.extent}`, clipped: `0,0,2,1 of ${target.extent}` },
        },
    ]),
];

// The empty rectangles a clear is issued with, for each attachment extent: those the attachment contains, and those it does not, with
// what WebGPU reports (null for the TypeError of a value that is not an unsigned integer)
const ClearTargets: Array<{ name: string; options?: ITargetOptions; lodLevel?: number; inside: number[][]; outside: Array<[number[], string | null]> }> = [
    {
        name: "the canvas",
        inside: [
            [0, 0, 0, 0],
            [400, 300, 0, 0],
            [400, 0, 0, 300],
            [0, 300, 400, 0],
            [399, 299, 1, 0],
            // WebGPU takes the integer part of each coordinate of the command
            [400.5, 0, 0, 5],
            [0, 300.5, 5, 0],
            [2, 2, 0.5, 4],
        ],
        outside: [
            [[401, 0, 0, 5], "401,295,0,5 is not contained in the 400x300"],
            [[0, -1, 5, 0], "0,301,5,0 is not contained in the 400x300"],
            [[396, 0, 5, 0], "396,300,5,0 is not contained in the 400x300"],
            // above the canvas: a negative top
            [[0, 301, 5, 0], null],
            [[0, 0, 0, 301], null],
            [[-1, 0, 0, 5], null],
            [[NaN, 0, 0, 5], null],
            [[0, 0, 0, -1], null],
            [[401.5, 0, 0, 5], "401,295,0,5 is not contained in the 400x300"],
            [[0, 0.5, 0, 301], null],
        ],
    },
    {
        name: "a 64x64 target",
        options: { width: 64, height: 64 },
        inside: [
            [64, 64, 0, 0],
            [0, 64, 64, 0],
            [64.5, 0, 0, 4],
            [0, 0, 4, 0.5],
            [-0.5, 0, 0, 4],
        ],
        outside: [
            [[65, 0, 0, 5], "65,0,0,5 is not contained in the 64x64"],
            [[0, 65, 5, 0], "0,65,5,0 is not contained in the 64x64"],
            [[0, 60, 0, 5], "0,60,0,5 is not contained in the 64x64"],
            [[0, -1, 5, 0], null],
            [[65.5, 0, 0, 5], "65,0,0,5 is not contained in the 64x64"],
            [[-1.5, 0, 0, 4], null],
        ],
    },
    {
        // a rectangle that the wrapper contains and the texture does not
        name: "a 128x128 wrapper on a 64x64 texture",
        options: { width: 128, height: 128, textureWidth: 64, textureHeight: 64 },
        inside: [[64, 0, 0, 64]],
        outside: [
            [[100, 0, 0, 5], "100,0,0,5 is not contained in the 64x64"],
            [[0, 128, 5, 0], "0,128,5,0 is not contained in the 64x64"],
        ],
    },
    {
        // a rectangle that the texture contains and the wrapper does not
        name: "a 16x16 wrapper on a 64x48 texture",
        options: { width: 16, height: 16, textureWidth: 64, textureHeight: 48 },
        inside: [[40, 48, 5, 0]],
        outside: [[[40, 49, 5, 0], "40,49,5,0 is not contained in the 64x48"]],
    },
    {
        name: "mip level 2 of a 64x64 target",
        options: { width: 64, height: 64 },
        lodLevel: 2,
        inside: [
            [16, 16, 0, 0],
            [16.5, 0, 0, 4],
        ],
        outside: [
            [[17, 0, 0, 1], "17,0,0,1 is not contained in the 16x16"],
            [[17.5, 0, 0, 1], "17,0,0,1 is not contained in the 16x16"],
        ],
    },
    {
        name: "a 128x128 wrapper with a 64x32 depth texture only",
        options: { width: 128, height: 128, textureWidth: 64, textureHeight: 32, depthOnly: true },
        inside: [[0, 32, 64, 0]],
        outside: [[[0, 33, 5, 0], "0,33,5,0 is not contained in the 64x32"]],
    },
];

describe.each(Modes)("WebGPU scissor, $name", (mode) => {
    it.each(Scenarios)("$name", (scenario) => {
        const harness = CreateHarness(mode);
        const expected: Partial<IFrame> = { clips: scenario.clips, errors: [] };
        if (scenario.scissorCommands !== undefined) {
            expected.scissorCommands = scenario.scissorCommands;
        }
        if (scenario.colorLoadClears !== undefined) {
            expected.colorLoadClears = scenario.colorLoadClears;
        }

        if (mode.snapshot !== undefined) {
            harness.engine.snapshotRenderingMode = mode.snapshot;
            harness.engine.snapshotRendering = true;
        }
        const first = harness.renderFrame(() => scenario.frame(harness));
        expect(first).toMatchObject(expected);
        expect(Object.keys(first.clips).sort()).toEqual(Object.keys(scenario.clips).sort());

        // the next frames are the same: those a snapshot plays go through the render passes of the frame it recorded
        expect(harness.snapshot.play).toBe(mode.snapshot !== undefined);
        expect(harness.renderFrame(() => scenario.frame(harness))).toEqual(first);
        expect(harness.renderFrame(() => scenario.frame(harness))).toEqual(first);
    });

    // only disableScissor() disables the scissor: WebGPU rejects a rectangle that is not one, as it does without this state
    it("does not take a rectangle with a negative size for a disabled scissor", () => {
        const draws = CreateHarness(mode);
        expect(() =>
            draws.renderFrame(() => {
                draws.engine.enableScissor(0, 0, -1, 0);
                draws.draw("invalid");
            })
        ).toThrow(TypeError);

        const clears = CreateHarness(mode);
        expect(() =>
            clears.renderFrame(() => {
                clears.engine.enableScissor(0, 0, -1, 0);
                clears.engine.clear(Black, true, true, true);
            })
        ).toThrow(TypeError);
    });

    it("does not clear an integer render target with a rectangle that is not empty", () => {
        const harness = CreateHarness(mode);
        const target = harness.target("integer", { width: 64, height: 64, integer: true });
        for (const rectangle of [
            [0, 0, 1, 1],
            [0, 0, -1, 0],
        ]) {
            expect(() =>
                harness.renderFrame(() => {
                    harness.engine.bindFramebuffer(target);
                    harness.engine.enableScissor(rectangle[0], rectangle[1], rectangle[2], rectangle[3]);
                    try {
                        harness.engine.clear(Black, true, true, true);
                    } finally {
                        harness.engine.unBindFramebuffer(target, true);
                    }
                })
            ).toThrow("scissored clears of integer color attachments are not supported");
        }
    });

    // the rectangle WebGPU gets is empty and in the target: there is nothing to clear, and no clear is drawn
    it("clears nothing in an integer render target with a rectangle that WebGPU gets empty", () => {
        const harness = CreateHarness(mode);
        const target = harness.target("integer", { width: 16, height: 16, integer: true });
        for (const rectangle of [
            [16.5, 0, 0, 4],
            [0, 16.5, 4, 0],
            [2, 2, 0.5, 4],
        ]) {
            const frame = harness.renderFrame(() => {
                harness.engine.bindFramebuffer(target);
                harness.engine.enableScissor(rectangle[0], rectangle[1], rectangle[2], rectangle[3]);
                try {
                    harness.engine.clear(Black, true, true, true);
                } finally {
                    harness.engine.disableScissor();
                    harness.engine.unBindFramebuffer(target, true);
                }
            });
            expect(frame.errors).toEqual([]);
            expect(frame.scissorCommands).toBe(0);
        }
    });

    describe.each(ClearTargets)("with an empty rectangle, a clear of $name", (clearTarget) => {
        const clearFrame = (harness: Harness, rectangle: number[], when: string) => {
            const wrapper = clearTarget.options ? harness.target(clearTarget.name, clearTarget.options) : null;
            const clear = () => {
                harness.engine.enableScissor(rectangle[0], rectangle[1], rectangle[2], rectangle[3]);
                try {
                    if (when === "between two rendering groups") {
                        harness.renderGroups([{}, { clear: true }]);
                    } else {
                        harness.engine.clear(when === "of the depth, before the render pass starts" ? null : Black, true, true, true);
                    }
                } finally {
                    harness.engine.disableScissor();
                }
            };
            if (wrapper) {
                harness.engine.bindFramebuffer(wrapper, 0, undefined, undefined, true, clearTarget.lodLevel);
            }
            try {
                if (when === "in the open render pass") {
                    harness.draw("before");
                }
                if (wrapper && when === "in the callback of unBindFramebuffer") {
                    harness.draw("before");
                    harness.engine.unBindFramebuffer(wrapper, true, clear);
                    return;
                }
                clear();
            } finally {
                if (wrapper && harness.engine._currentRenderTarget) {
                    harness.engine.unBindFramebuffer(wrapper, true);
                }
            }
        };
        const whens = ["before the render pass starts", "of the depth, before the render pass starts", "in the open render pass", "between two rendering groups"];
        if (clearTarget.options) {
            whens.push("in the callback of unBindFramebuffer");
        }
        const startSnapshot = (harness: Harness) => {
            if (mode.snapshot !== undefined) {
                harness.engine.snapshotRenderingMode = mode.snapshot;
                harness.engine.snapshotRendering = true;
            }
        };

        describe.each(whens)("%s", (when) => {
            const drawsBefore = when === "in the open render pass" || when === "in the callback of unBindFramebuffer";

            // the attachment contains the rectangle: there is no pixel to clear, and nothing for WebGPU to report
            it.each(clearTarget.inside.map((rectangle) => ({ rectangle })))("clears nothing with $rectangle", ({ rectangle }) => {
                const harness = CreateHarness(mode);
                startSnapshot(harness);
                const first = harness.renderFrame(() => clearFrame(harness, rectangle, when));
                expect(first.errors).toEqual([]);
                expect(first.scissorCommands).toBe(0);
                expect(Object.keys(first.clips)).toEqual(drawsBefore ? ["before"] : []);
                expect(first.colorLoadClears).toBe(0);
                // the clear starts no render pass (a snapshot starts the one of a render target when the target is bound)
                expect(first.passes).toBe(drawsBefore || (clearTarget.options && mode.snapshot !== undefined) ? 1 : 0);
                expect(harness.renderFrame(() => clearFrame(harness, rectangle, when))).toEqual(first);
            });

            // the attachment does not contain the rectangle: WebGPU reports it, as it does for a rectangle with pixels
            it.each(clearTarget.outside.filter((row) => row[1] !== null))("lets WebGPU report %j", (rectangle, error) => {
                const harness = CreateHarness(mode);
                startSnapshot(harness);
                const first = harness.renderFrame(() => clearFrame(harness, rectangle, when));
                expect(first.errors).toEqual([`scissor ${error} attachment`]);
                const second = harness.renderFrame(() => clearFrame(harness, rectangle, when));
                expect(second.errors).toEqual(first.errors);
            });

            // a coordinate that is not an unsigned integer
            it.each(clearTarget.outside.filter((row) => row[1] === null))("lets WebGPU throw for %j", (rectangle) => {
                const harness = CreateHarness(mode);
                startSnapshot(harness);
                expect(() => harness.renderFrame(() => clearFrame(harness, rectangle, when))).toThrow(TypeError);
            });
        });

        it("does not clear an integer attachment with an empty rectangle that the attachment does not contain", () => {
            if (!clearTarget.options || clearTarget.options.depthOnly) {
                return;
            }
            const harness = CreateHarness(mode);
            const target = harness.target("integer", { ...clearTarget.options, integer: true });
            const rectangle = clearTarget.outside[0][0];
            expect(() =>
                harness.renderFrame(() => {
                    harness.engine.bindFramebuffer(target, 0, undefined, undefined, true, clearTarget.lodLevel);
                    harness.engine.enableScissor(rectangle[0], rectangle[1], rectangle[2], rectangle[3]);
                    try {
                        harness.engine.clear(Black, true, true, true);
                    } finally {
                        harness.engine.unBindFramebuffer(target, true);
                    }
                })
            ).toThrow("scissored clears of integer color attachments are not supported");
        });
    });
});

// The draws of a render pass are encoded in the pass, or in the bundle list the pass runs when it ends. When they go from one to the
// other in an open render pass, the scissor they were last encoded with is not the one of where they are now encoded.
const StreamTargets: Array<{ name: string; options?: ITargetOptions; extent: string }> = [
    { name: "the canvas", extent: "400x300" },
    { name: "a 64x64 target", options: { width: 64, height: 64 }, extent: "64x64" },
    { name: "a 128x128 wrapper on a 64x64 texture", options: { width: 128, height: 128, textureWidth: 64, textureHeight: 64 }, extent: "64x64" },
];

const RectangleA = [1, 1, 3, 2];
const RectangleB = [4, 4, 8, 8];

interface IStreamScenario {
    name: string;
    /** the bundle list is where the draws are encoded when the frame starts (default: the render pass) */
    bundleList?: boolean;
    /** a snapshot is being recorded when the first frame starts */
    recording?: boolean;
    frame: (harness: Harness, steps: IStreamSteps) => void;
    /** the rectangle each draw ran with in the first frame: null for the whole attachment */
    clips: { [name: string]: Nullable<number[]> };
    /** the same for the frames a snapshot plays, if the frame leaves one */
    played?: { [name: string]: Nullable<number[]> };
}

interface IStreamSteps {
    scissor: (rectangle: Nullable<number[]>) => void;
    // in the first frame only: the next ones are those the snapshot plays, if it is left enabled
    startSnapshot: () => void;
    stopSnapshot: () => void;
    resetSnapshot: () => void;
}

const StreamScenarios: IStreamScenario[] = [
    {
        name: "sets the rectangle of the first recorded draw, after a draw in the render pass with the same rectangle",
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.startSnapshot();
            h.draw("recorded");
            h.draw("recorded next");
        },
        clips: { direct: RectangleA, recorded: RectangleA, "recorded next": RectangleA },
        played: { recorded: RectangleA, "recorded next": RectangleA },
    },
    {
        name: "sets the rectangle of the first recorded draw, after a draw in the render pass and a clear of the snapshot with the same rectangle",
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.startSnapshot();
            h.engine.clear(null, false, true, true);
            h.draw("recorded");
        },
        clips: { direct: RectangleA, clear: RectangleA, recorded: RectangleA },
        played: { clear: RectangleA, recorded: RectangleA },
    },
    {
        name: "sets the rectangle of the first recorded draw, after a draw in the render pass and a clear of the snapshot with another rectangle",
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.startSnapshot();
            steps.scissor(RectangleB);
            h.engine.clear(null, false, true, true);
            steps.scissor(RectangleA);
            h.draw("recorded");
        },
        clips: { direct: RectangleA, clear: RectangleB, recorded: RectangleA },
        played: { clear: RectangleB, recorded: RectangleA },
    },
    {
        name: "sets the rectangle of the first recorded draw, after a clear in the render pass with the same rectangle",
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.engine.clear(null, false, true, true);
            steps.startSnapshot();
            h.draw("recorded");
        },
        clips: { clear: RectangleA, recorded: RectangleA },
        played: { clear: RectangleA, recorded: RectangleA },
    },
    {
        name: "sets the whole attachment for the first recorded draw, after a draw in the render pass with a rectangle",
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.startSnapshot();
            steps.scissor(null);
            h.draw("recorded");
        },
        clips: { direct: RectangleA, recorded: null },
        played: { recorded: null },
    },
    {
        name: "sets the whole attachment for the first recorded draw, after draws in the render pass that restored it",
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.scissor(null);
            h.draw("restored");
            steps.startSnapshot();
            h.draw("recorded");
            steps.scissor(RectangleA);
            h.draw("recorded clipped");
        },
        clips: { direct: RectangleA, restored: null, recorded: null, "recorded clipped": RectangleA },
        played: { recorded: null, "recorded clipped": RectangleA },
    },
    {
        name: "sets the rectangle of the first draw in the render pass, after a recorded draw with the same rectangle",
        recording: true,
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("recorded");
            steps.stopSnapshot();
            h.draw("direct");
            h.draw("direct next");
        },
        // the bundle list of a snapshot that is not recorded any more is not run
        clips: { direct: RectangleA, "direct next": RectangleA },
    },
    {
        name: "sets the whole attachment for the first draw in the render pass, after a recorded draw with a rectangle",
        recording: true,
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("recorded");
            steps.stopSnapshot();
            steps.scissor(null);
            h.draw("direct");
        },
        clips: { direct: null },
    },
    {
        name: "sets the rectangle of the next draw in the render pass, after a clear of a snapshot that recorded no draw",
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.startSnapshot();
            steps.scissor(RectangleB);
            h.engine.clear(null, false, true, true);
            steps.stopSnapshot();
            steps.scissor(RectangleA);
            h.draw("direct again");
        },
        clips: { direct: RectangleA, clear: RectangleB, "direct again": RectangleA },
    },
    {
        name: "sets the rectangle of the next draw in the render pass, after a clear of a snapshot with the same rectangle",
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.startSnapshot();
            h.engine.clear(null, false, true, true);
            steps.stopSnapshot();
            h.draw("direct again");
        },
        clips: { direct: RectangleA, clear: RectangleA, "direct again": RectangleA },
    },
    {
        name: "sets the rectangle each time the draws go to the render pass or to the bundle list of a snapshot",
        recording: true,
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("recorded");
            steps.stopSnapshot();
            h.draw("direct");
            steps.startSnapshot();
            h.draw("recorded again");
            steps.scissor(null);
            h.draw("recorded whole");
        },
        clips: { recorded: RectangleA, direct: RectangleA, "recorded again": RectangleA, "recorded whole": null },
        played: { recorded: RectangleA, "recorded again": RectangleA, "recorded whole": null },
    },
    // the first recorded draw has no scissor command: the bundle list runs it with the whole attachment, after the draw in the pass
    {
        name: "keeps the whole attachment for the first recorded draw, after a draw in the render pass with a rectangle (snapshot recorded again, without a rectangle)",
        recording: true,
        frame: (h, steps) => {
            h.draw("recorded");
            steps.stopSnapshot();
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.startSnapshot();
            steps.scissor(null);
            h.draw("recorded whole");
        },
        clips: { recorded: null, direct: RectangleA, "recorded whole": null },
        played: { recorded: null, "recorded whole": null },
    },
    {
        name: "keeps the whole attachment for the first recorded draw, after a draw in the render pass with a rectangle (snapshot recorded again, with it)",
        recording: true,
        frame: (h, steps) => {
            h.draw("recorded");
            steps.stopSnapshot();
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.startSnapshot();
            h.draw("recorded clipped");
        },
        clips: { recorded: null, direct: RectangleA, "recorded clipped": RectangleA },
        played: { recorded: null, "recorded clipped": RectangleA },
    },
    {
        name: "keeps the commands of a snapshot that is recorded again in the render pass",
        recording: true,
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("recorded");
            steps.resetSnapshot();
            h.draw("recorded again");
        },
        clips: { recorded: RectangleA, "recorded again": RectangleA },
        played: { recorded: RectangleA, "recorded again": RectangleA },
    },
    {
        name: "sets the rectangle of the first draw in the render pass, after a draw in the bundle list with the same rectangle",
        bundleList: true,
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("bundled");
            h.engine.compatibilityMode = true;
            h.draw("direct");
            h.engine.compatibilityMode = false;
            h.draw("bundled again");
        },
        clips: { bundled: RectangleA, direct: RectangleA, "bundled again": RectangleA },
    },
    {
        name: "keeps the whole attachment for the first draw in the bundle list, after a draw in the render pass with a rectangle",
        bundleList: true,
        frame: (h, steps) => {
            h.draw("bundled");
            h.engine.compatibilityMode = true;
            steps.scissor(RectangleA);
            h.draw("direct");
            h.engine.compatibilityMode = false;
            h.draw("bundled clipped");
        },
        clips: { bundled: null, direct: RectangleA, "bundled clipped": RectangleA },
    },
    {
        name: "sets the whole attachment for the first draw in the bundle list, after draws in the render pass",
        frame: (h, steps) => {
            steps.scissor(RectangleA);
            h.draw("direct");
            steps.scissor(null);
            h.draw("restored");
            steps.scissor(RectangleA);
            h.draw("direct again");
            h.engine.compatibilityMode = false;
            steps.scissor(null);
            h.draw("bundled");
            steps.scissor(RectangleA);
            h.draw("bundled clipped");
        },
        clips: { direct: RectangleA, restored: null, "direct again": RectangleA, bundled: null, "bundled clipped": RectangleA },
    },
];

describe.each(StreamTargets)("WebGPU scissor, when the draws change of command stream in the render pass of $name", (streamTarget) => {
    const clipsOf = (clips: { [name: string]: Nullable<number[]> }) => {
        const [width, height] = streamTarget.extent.split("x").map(Number);
        const result: { [name: string]: string } = {};
        for (const name in clips) {
            const rectangle = clips[name];
            // from the bottom of the canvas, from the top of a render target
            const top = rectangle ? (streamTarget.options ? rectangle[1] : height - rectangle[3] - rectangle[1]) : 0;
            result[name] = (rectangle ? [rectangle[0], top, rectangle[2], rectangle[3]] : [0, 0, width, height]).join(",") + ` of ${streamTarget.extent}`;
        }
        return result;
    };

    describe.each([
        { name: "standard", snapshot: Constants.SNAPSHOTRENDERING_STANDARD },
        { name: "fast", snapshot: Constants.SNAPSHOTRENDERING_FAST },
    ])("$name snapshot", (snapshotMode) => {
        it.each(StreamScenarios)("$name", (scenario) => {
            const harness = CreateHarness({ name: "", compatibilityMode: !scenario.bundleList });
            harness.engine.snapshotRenderingMode = snapshotMode.snapshot;
            if (scenario.recording) {
                harness.engine.snapshotRendering = true;
            }
            let frameIndex = 0;
            const steps: IStreamSteps = {
                scissor: (rectangle) => {
                    if (rectangle) {
                        harness.engine.enableScissor(rectangle[0], rectangle[1], rectangle[2], rectangle[3]);
                    } else {
                        harness.engine.disableScissor();
                    }
                },
                startSnapshot: () => {
                    if (frameIndex === 0) {
                        harness.engine.snapshotRendering = true;
                    }
                },
                stopSnapshot: () => {
                    if (frameIndex === 0) {
                        harness.engine.snapshotRendering = false;
                    }
                },
                resetSnapshot: () => {
                    if (frameIndex === 0) {
                        harness.engine.snapshotRenderingReset();
                    }
                },
            };
            const render = () =>
                harness.renderFrame(() => {
                    const wrapper = streamTarget.options ? harness.target(streamTarget.name, streamTarget.options) : null;
                    if (wrapper) {
                        harness.engine.bindFramebuffer(wrapper);
                    }
                    scenario.frame(harness, steps);
                    if (wrapper) {
                        harness.engine.unBindFramebuffer(wrapper, true);
                    }
                });

            const first = render();
            expect(first.errors).toEqual([]);
            expect(first.clips).toEqual(clipsOf(scenario.clips));

            expect(harness.snapshot.play).toBe(scenario.played !== undefined);
            // the bundle list recorded from the middle of a render pass runs in a render pass that starts on its whole attachment
            for (frameIndex = 1; scenario.played && frameIndex < 3; frameIndex++) {
                const played = render();
                expect(played.errors).toEqual([]);
                expect(played.clips).toEqual(clipsOf(scenario.played));
            }
        });
    });
});
