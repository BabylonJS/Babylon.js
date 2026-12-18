import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinEngine } from "core/Engines/thinEngine";
import { WebGLRenderTargetWrapper } from "core/Engines/WebGL/webGLRenderTargetWrapper";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { Scene } from "core/scene";
import { Constants } from "core/Engines/constants";

import "core/Engines/Extensions/engine.multiview";
import "core/Engines/Extensions/engine.renderTarget";

// The WebGL calls the engine makes to bind a multiview target, recorded by name
interface IRecordingGL {
    calls: string[];
    [name: string]: unknown;
}

function CreateRecordingGL(): IRecordingGL {
    const calls: string[] = [];
    const constants = {
        FRAMEBUFFER: 0x8d40,
        DRAW_FRAMEBUFFER: 0x8ca9,
        COLOR_ATTACHMENT0: 0x8ce0,
        DEPTH_ATTACHMENT: 0x8d00,
        DEPTH_STENCIL_ATTACHMENT: 0x821a,
        STENCIL_ATTACHMENT: 0x8d20,
        RENDERBUFFER: 0x8d41,
        TEXTURE_2D: 0x0de1,
        TEXTURE_2D_ARRAY: 0x8c1a,
        RGBA8: 0x8058,
        DEPTH24_STENCIL8: 0x88f0,
    };
    const record =
        (name: string) =>
        (...args: unknown[]) => {
            calls.push(`${name}(${args.map((arg) => (typeof arg === "object" && arg ? ((arg as { name?: string }).name ?? "object") : String(arg))).join(", ")})`);
        };
    const textures = ["color0", "depth0", "depthStencil"];
    const gl: IRecordingGL = {
        calls,
        ...constants,
        createFramebuffer: () => ({ name: "framebuffer" }),
        createTexture: () => ({ name: textures.shift() }),
        bindTexture: record("bindTexture"),
        texStorage3D: record("texStorage3D"),
        deleteTexture: () => {},
        deleteFramebuffer: () => {},
        deleteRenderbuffer: () => {},
        bindFramebuffer: record("bindFramebuffer"),
        framebufferTexture2D: record("framebufferTexture2D"),
        framebufferTextureLayer: record("framebufferTextureLayer"),
        framebufferRenderbuffer: record("framebufferRenderbuffer"),
        createRenderbuffer: () => ({ name: "renderbuffer" }),
        viewport: record("viewport"),
    };
    // Other calls (texture parameters and storage, renderbuffer storage) do nothing
    return new Proxy(gl, { get: (target, key) => (key in target ? target[key as string] : typeof key === "string" && /^[a-z]/.test(key) ? () => {} : undefined) });
}

describe("Multiview framebuffer binding (WebGL)", () => {
    let engine: NullEngine;
    let gl: IRecordingGL;
    let target: MultiviewRenderTarget;
    let wrapper: WebGLRenderTargetWrapper;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 128, renderHeight: 128, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        const scene = new Scene(engine);
        gl = CreateRecordingGL();
        (engine as any)._gl = gl;
        (engine as any)._webGLVersion = 2;
        const caps = engine.getCaps();
        const extension = {
            framebufferTextureMultiviewOVR: (_target: number, attachment: number, texture: { name: string }) => gl.calls.push(`attachMultiview(${attachment}, ${texture.name})`),
            framebufferTextureMultisampleMultiviewOVR: (_target: number, attachment: number, texture: { name: string }) =>
                gl.calls.push(`attachMultisampleMultiview(${attachment}, ${texture.name})`),
        };
        caps.multiview = extension;
        // OCULUS_multiview, as on Quest: the attachments render to implicit multisample buffers
        caps.oculusMultiview = extension;
        // the engine's own WebGL target and binding code, not NullEngine's headless overrides
        engine._createHardwareRenderTargetWrapper = (isMulti, isCube, size) => new WebGLRenderTargetWrapper(isMulti, isCube, size, engine, gl as unknown as WebGLRenderingContext);
        engine.createMultiviewRenderTargetTexture = Engine.prototype.createMultiviewRenderTargetTexture;
        engine.bindFramebuffer = ThinEngine.prototype.bindFramebuffer;
        engine.bindMultiviewFramebuffer = Engine.prototype.bindMultiviewFramebuffer;

        // a multiview target as the engine creates it: its texture and depth placeholder have no WebGL texture
        target = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
        wrapper = target.renderTarget as WebGLRenderTargetWrapper;
    });

    afterEach(() => {
        engine.dispose();
    });

    function Bind(): string[] {
        gl.calls.length = 0;
        engine.bindMultiviewFramebuffer(wrapper);
        engine.restoreDefaultFramebuffer();
        return gl.calls.filter((call) => !call.startsWith("bindFramebuffer") && !call.startsWith("viewport"));
    }

    it("leaves the attachments of a multiview target to the multiview extension", () => {
        const calls = Bind();

        expect(calls.filter((call) => call.startsWith("framebufferTexture2D") || call.startsWith("framebufferTextureLayer"))).toEqual([]);
    });

    it("keeps the texture arrays attached when the camera binds the target again", () => {
        expect(Bind()).toEqual([`attachMultisampleMultiview(${gl.COLOR_ATTACHMENT0}, color0)`, `attachMultisampleMultiview(${gl.DEPTH_STENCIL_ATTACHMENT}, depth0)`]);

        // after rendering a shadow map or a refraction background
        expect(Bind()).toEqual([]);
    });

    it("has the depth placeholder a multiview target is created with", () => {
        expect(wrapper._depthStencilTexture).toBe(wrapper.texture);
        expect(wrapper.texture!.isMultiview).toBe(true);
        expect(wrapper.texture!._hardwareTexture).toBeFalsy();
    });

    it("attaches texture arrays that replace the ones of the target", () => {
        Bind();
        wrapper._colorTextureArray = { name: "color1" } as WebGLTexture;
        wrapper._depthStencilTextureArray = { name: "depth1" } as WebGLTexture;

        expect(Bind()).toEqual([`attachMultisampleMultiview(${gl.COLOR_ATTACHMENT0}, color1)`, `attachMultisampleMultiview(${gl.DEPTH_STENCIL_ATTACHMENT}, depth1)`]);
    });

    it("attaches the texture arrays again after another attachment was written to the framebuffer", () => {
        Bind();
        const texture = new InternalTexture(engine, InternalTextureSource.Unknown, true);
        texture._hardwareTexture = { underlyingResource: { name: "texture2D" } } as any;
        wrapper.setTexture(texture, 0, false);

        expect(Bind()).toEqual([`attachMultisampleMultiview(${gl.COLOR_ATTACHMENT0}, color0)`, `attachMultisampleMultiview(${gl.DEPTH_STENCIL_ATTACHMENT}, depth0)`]);
        expect(Bind()).toEqual([]);
    });

    it("attaches the texture arrays again after a depth/stencil buffer was attached to the framebuffer", () => {
        engine.getCaps().depthTextureExtension = true;
        engine._createDepthStencilTexture = ThinEngine.prototype._createDepthStencilTexture;
        Bind();
        gl.calls.length = 0;
        // a fresh target: there is no depth/stencil buffer to replace
        expect(wrapper._depthStencilBuffer).toBeNull();
        wrapper.createDepthStencilTexture(0, true, true, 1, Constants.TEXTUREFORMAT_DEPTH24_STENCIL8);

        // the target has no depth buffer of its own: a stencil buffer
        expect(gl.calls).toContain(`framebufferRenderbuffer(${gl.FRAMEBUFFER}, ${gl.STENCIL_ATTACHMENT}, ${gl.RENDERBUFFER}, renderbuffer)`);
        expect(Bind()).toEqual([`attachMultisampleMultiview(${gl.COLOR_ATTACHMENT0}, color0)`, `attachMultisampleMultiview(${gl.DEPTH_STENCIL_ATTACHMENT}, depth0)`]);
        expect(Bind()).toEqual([]);
    });

    it("attaches the texture arrays again with a new sample count", () => {
        engine.updateRenderTargetTextureSampleCount = Engine.prototype.updateRenderTargetTextureSampleCount;
        Bind();
        const attached: number[] = [];
        engine.getCaps().oculusMultiview!.framebufferTextureMultisampleMultiviewOVR = (_target: number, _attachment: number, _texture: unknown, _level: number, samples: number) =>
            attached.push(samples);
        wrapper.setSamples(4);

        Bind();
        expect(attached).toEqual([4, 4]);
        expect(Bind()).toEqual([]);
    });

    it("attaches the texture arrays of a target rebuilt into the same wrapper", () => {
        Bind();
        // as when the context is restored: a new framebuffer and arrays, moved into the wrapper the camera keeps
        // the engine's own WebGL signature (installed above), which takes the texture arrays; NullEngine's override does not
        const rebuilt = (engine as Engine).createMultiviewRenderTargetTexture(
            64,
            64,
            { name: "color1" } as WebGLTexture,
            { name: "depth1" } as WebGLTexture
        ) as WebGLRenderTargetWrapper;
        (rebuilt as any)._swapRenderTargetWrapper(wrapper);

        expect(Bind()).toEqual([`attachMultisampleMultiview(${gl.COLOR_ATTACHMENT0}, color1)`, `attachMultisampleMultiview(${gl.DEPTH_STENCIL_ATTACHMENT}, depth1)`]);
        expect(Bind()).toEqual([]);
    });

    it("attaches a space warp target's arrays on every bind, without the generic attachments", () => {
        engine.bindSpaceWarpFramebuffer = Engine.prototype.bindSpaceWarpFramebuffer;
        const spaceWarp = (engine as Engine).createMultiviewRenderTargetTexture(64, 64, { name: "motion" } as WebGLTexture, { name: "motionDepth" } as WebGLTexture);
        const bind = () => {
            gl.calls.length = 0;
            engine.bindSpaceWarpFramebuffer(spaceWarp);
            engine.restoreDefaultFramebuffer();
            return gl.calls.filter((call) => !call.startsWith("bindFramebuffer") && !call.startsWith("viewport"));
        };

        const expected = [`attachMultiview(${gl.COLOR_ATTACHMENT0}, motion)`, `attachMultiview(${gl.DEPTH_ATTACHMENT}, motionDepth)`];
        expect(bind()).toEqual(expected);
        expect(bind()).toEqual(expected);
    });
});

describe("Multiview layer copy framebuffers (WebGL)", () => {
    function createCopyFixture() {
        const engine = new NullEngine({ renderWidth: 128, renderHeight: 128, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        let nextFbId = 0;
        const createdFramebuffers: Array<{ name: string }> = [];
        const deletedFramebuffers: Array<{ name: string }> = [];
        let contextLost = false;
        const gl = {
            FRAMEBUFFER: 0x8d40,
            READ_FRAMEBUFFER: 0x8ca8,
            DRAW_FRAMEBUFFER: 0x8ca9,
            COLOR_ATTACHMENT0: 0x8ce0,
            TEXTURE_2D: 0x0de1,
            COLOR_BUFFER_BIT: 0x4000,
            NEAREST: 0x2600,
            createFramebuffer: () => {
                const fb = { name: `copyFb${nextFbId++}` };
                createdFramebuffers.push(fb);
                return fb;
            },
            deleteFramebuffer: (fb: { name: string }) => {
                deletedFramebuffers.push(fb);
            },
            bindFramebuffer: () => {},
            framebufferTextureLayer: () => {},
            framebufferTexture2D: () => {},
            blitFramebuffer: () => {},
            isContextLost: () => contextLost,
            getExtension: () => null,
            disableVertexAttribArray: () => {},
        };
        (engine as any)._gl = gl;
        (engine as any)._webGLVersion = 2;
        engine._copyMultiviewLayer = Engine.prototype._copyMultiviewLayer;

        const sourceTexture = new InternalTexture(engine, InternalTextureSource.Unknown, true);
        sourceTexture.width = 64;
        sourceTexture.height = 64;
        sourceTexture._hardwareTexture = { underlyingResource: { name: "srcArray" } } as any;
        const targetTexture = new InternalTexture(engine, InternalTextureSource.Unknown, true);
        targetTexture.width = 64;
        targetTexture.height = 64;
        targetTexture._hardwareTexture = { underlyingResource: { name: "dstTex" } } as any;
        const layerWrapper = { texture: sourceTexture } as any;

        const copy = () => engine._copyMultiviewLayer([layerWrapper], 0, [targetTexture]);
        const setContextLost = (lost: boolean) => {
            contextLost = lost;
        };

        return { engine, createdFramebuffers, deletedFramebuffers, copy, setContextLost };
    }

    it("deletes both cached layer-copy framebuffers on engine disposal", () => {
        const { engine, createdFramebuffers, deletedFramebuffers, copy } = createCopyFixture();

        copy();
        copy();
        expect(createdFramebuffers).toHaveLength(2);
        expect(deletedFramebuffers).toHaveLength(0);
        expect((engine as Engine)._multiviewLayerCopyFramebuffers).toEqual(createdFramebuffers);

        engine.dispose();

        expect(deletedFramebuffers).toEqual(createdFramebuffers);
        expect((engine as Engine)._multiviewLayerCopyFramebuffers).toBeUndefined();
    });

    it("does not delete lost-context framebuffers on disposal, and deletes recreated ones", () => {
        const { engine, createdFramebuffers, deletedFramebuffers, copy } = createCopyFixture();

        copy();
        const lostPair = createdFramebuffers.slice();
        expect(lostPair).toHaveLength(2);

        engine.onContextLostObservable.notifyObservers(engine);
        expect((engine as Engine)._multiviewLayerCopyFramebuffers).toBeUndefined();
        expect(deletedFramebuffers).toHaveLength(0);

        // Recreate after context restoration, then dispose: only the new pair should be deleted.
        copy();
        const restoredPair = createdFramebuffers.slice(2);
        expect(restoredPair).toHaveLength(2);

        engine.dispose();

        expect(deletedFramebuffers).toEqual(restoredPair);
        expect((engine as Engine)._multiviewLayerCopyFramebuffers).toBeUndefined();
    });

    it("skips deleting cached framebuffers during disposal if the GL context is already lost", () => {
        const { engine, createdFramebuffers, deletedFramebuffers, copy, setContextLost } = createCopyFixture();

        copy();
        expect(createdFramebuffers).toHaveLength(2);
        setContextLost(true);

        engine.dispose();

        expect(deletedFramebuffers).toHaveLength(0);
        expect((engine as Engine)._multiviewLayerCopyFramebuffers).toBeUndefined();
    });
});
