import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinEngine } from "core/Engines/thinEngine";
import { type WebGLRenderTargetWrapper } from "core/Engines/WebGL/webGLRenderTargetWrapper";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { Scene } from "core/scene";

import "core/Engines/Extensions/engine.multiview";

// The WebGL calls the engine makes to bind a multiview target, recorded by name
interface IRecordingGL {
    calls: string[];
    [name: string]: unknown;
}

function CreateRecordingGL(): IRecordingGL {
    const calls: string[] = [];
    const constants = { FRAMEBUFFER: 0x8d40, DRAW_FRAMEBUFFER: 0x8ca9, COLOR_ATTACHMENT0: 0x8ce0, DEPTH_ATTACHMENT: 0x8d00, DEPTH_STENCIL_ATTACHMENT: 0x821a, TEXTURE_2D: 0x0de1 };
    const record =
        (name: string) =>
        (...args: unknown[]) => {
            calls.push(`${name}(${args.map((arg) => (typeof arg === "object" && arg ? ((arg as { name?: string }).name ?? "object") : String(arg))).join(", ")})`);
        };
    return {
        calls,
        ...constants,
        bindFramebuffer: record("bindFramebuffer"),
        framebufferTexture2D: record("framebufferTexture2D"),
        framebufferTextureLayer: record("framebufferTextureLayer"),
        viewport: record("viewport"),
    };
}

describe("Multiview framebuffer binding (WebGL)", () => {
    let engine: NullEngine;
    let gl: IRecordingGL;
    let target: MultiviewRenderTarget;
    let wrapper: WebGLRenderTargetWrapper;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 128, renderHeight: 128, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        const scene = new Scene(engine);
        target = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
        wrapper = target.renderTarget as WebGLRenderTargetWrapper;
        // what a WebXR multiview projection layer provides
        wrapper._framebuffer = { name: "framebuffer" } as WebGLFramebuffer;
        wrapper._colorTextureArray = { name: "color0" } as WebGLTexture;
        wrapper._depthStencilTextureArray = { name: "depth0" } as WebGLTexture;

        gl = CreateRecordingGL();
        (engine as any)._gl = gl;
        const caps = engine.getCaps();
        const extension = {
            framebufferTextureMultiviewOVR: (_target: number, attachment: number, texture: { name: string }) => gl.calls.push(`attachMultiview(${attachment}, ${texture.name})`),
            framebufferTextureMultisampleMultiviewOVR: (_target: number, attachment: number, texture: { name: string }) =>
                gl.calls.push(`attachMultisampleMultiview(${attachment}, ${texture.name})`),
        };
        caps.multiview = extension;
        // OCULUS_multiview, as on Quest: the attachments render to implicit multisample buffers
        caps.oculusMultiview = extension;
        // the engine's own binding code, not NullEngine's headless overrides
        engine.bindFramebuffer = ThinEngine.prototype.bindFramebuffer;
        engine.bindMultiviewFramebuffer = Engine.prototype.bindMultiviewFramebuffer;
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

    it("attaches the texture arrays a frame of the XR session gives", () => {
        Bind();
        wrapper._colorTextureArray = { name: "color1" } as WebGLTexture;
        wrapper._depthStencilTextureArray = { name: "depth1" } as WebGLTexture;

        expect(Bind()).toEqual([`attachMultisampleMultiview(${gl.COLOR_ATTACHMENT0}, color1)`, `attachMultisampleMultiview(${gl.DEPTH_STENCIL_ATTACHMENT}, depth1)`]);
    });
});
