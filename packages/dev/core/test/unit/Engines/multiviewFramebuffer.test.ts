import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinEngine } from "core/Engines/thinEngine";
import { WebGLRenderTargetWrapper } from "core/Engines/WebGL/webGLRenderTargetWrapper";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { Scene } from "core/scene";
import { Constants } from "core/Engines/constants";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { type RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Nullable } from "core/types";

import "core/Engines/Extensions/engine.multiview";
import "core/Engines/Extensions/engine.renderTarget";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";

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
    let scene: Scene;
    let gl: IRecordingGL;
    let target: MultiviewRenderTarget;
    let wrapper: WebGLRenderTargetWrapper;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 128, renderHeight: 128, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        scene = new Scene(engine);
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
        vi.restoreAllMocks();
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

    // A scene that defers the clear of a camera's target clears it when something binds that target (Scene._issueDeferredClearOnBind):
    // the bind of a multiview target is reported once the multiview extension has attached its texture arrays, not by the generic bind
    // that comes first, so that the clear is issued into the arrays (and, by OVR_multiview, into both views)
    it.each([
        { case: "the target's arrays are attached already", replaced: false },
        { case: "the target's arrays are replaced", replaced: true },
    ])("reports the bind of a multiview target once its texture arrays are attached, when $case", ({ replaced }) => {
        engine.bindSpaceWarpFramebuffer = Engine.prototype.bindSpaceWarpFramebuffer;
        const spaceWarp = (engine as Engine).createMultiviewRenderTargetTexture(64, 64, { name: "motion" } as WebGLTexture, { name: "motionDepth" } as WebGLTexture);
        Bind();
        const reported: Array<Nullable<RenderTargetWrapper>> = [];
        engine._onFramebufferBound = (renderTarget) => {
            reported.push(renderTarget);
            gl.calls.push(`bound(${renderTarget === wrapper ? "views" : renderTarget === spaceWarp ? "space warp" : "another target"})`);
        };
        if (replaced) {
            wrapper._colorTextureArray = { name: "color1" } as WebGLTexture;
            wrapper._depthStencilTextureArray = { name: "depth1" } as WebGLTexture;
        }

        expect(Bind()).toEqual(
            replaced
                ? [`attachMultisampleMultiview(${gl.COLOR_ATTACHMENT0}, color1)`, `attachMultisampleMultiview(${gl.DEPTH_STENCIL_ATTACHMENT}, depth1)`, "bound(views)"]
                : ["bound(views)"]
        );
        gl.calls.length = 0;
        engine.bindSpaceWarpFramebuffer(spaceWarp);
        expect(gl.calls.filter((call) => !call.startsWith("bindFramebuffer") && !call.startsWith("viewport"))).toEqual([
            `attachMultiview(${gl.COLOR_ATTACHMENT0}, motion)`,
            `attachMultiview(${gl.DEPTH_ATTACHMENT}, motionDepth)`,
            "bound(space warp)",
        ]);
        // reported once each, and the listener is the engine's again
        expect(reported).toEqual([wrapper, spaceWarp]);
        expect(engine._onFramebufferBound).not.toBeNull();
        engine._onFramebufferBound = null;
    });

    it("gives the engine its bind listener back when the generic bind of a multiview target throws", () => {
        const listener = () => {};
        engine._onFramebufferBound = listener;
        engine.bindFramebuffer = () => {
            throw new Error("bind");
        };

        expect(() => engine.bindMultiviewFramebuffer(wrapper)).toThrow("bind");
        expect(engine._onFramebufferBound).toBe(listener);
        engine._onFramebufferBound = null;
    });

    // A WebXR multiview camera, whose clear the scene defers past its render targets: a LOD level selection callback in a render target's
    // pass (with the pass's color writes off and a scissor, as a hook may set) binds the camera's output with bindMultiviewFramebuffer
    // to draw into it. The clear comes in that bind, after the multiview attachments, into both views of the arrays bound at that time,
    // with the color writes and scissor of the clear's record point, and the callback finds its own state after it.
    it.each([
        { case: "kept", replaced: false },
        { case: "replaced in the pass", replaced: true },
    ])("clears both views of a multiview camera's arrays, $case, when a hook in a render target's pass binds the camera's output", ({ replaced }) => {
        const events: string[] = [];
        const Scissor = () =>
            engine._currentScissorEnabled ? `${engine._currentScissorX} ${engine._currentScissorY} ${engine._currentScissorWidth} ${engine._currentScissorHeight}` : "none";
        const Bound = () => (engine._currentRenderTarget === wrapper ? "views" : engine._currentRenderTarget ? "another target" : "canvas");
        engine.getCaps().oculusMultiview!.framebufferTextureMultisampleMultiviewOVR = (
            _target: number,
            attachment: number,
            texture: { name: string },
            _level: number,
            _samples: number,
            baseViewIndex: number,
            numViews: number
        ) => events.push(`attach ${attachment === gl.COLOR_ATTACHMENT0 ? "color" : "depth/stencil"} ${texture.name}, views ${baseViewIndex} to ${baseViewIndex + numViews - 1}`);
        vi.spyOn(engine, "clear").mockImplementation((color, backBuffer, depth, stencil) => {
            if (Bound() === "views") {
                events.push(`clear views: color ${!!color && backBuffer}, depth ${depth}, stencil ${stencil}, color writes ${engine.getColorWrite()}, scissor ${Scissor()}`);
            }
        });

        // a rig as WebXR builds it for a multiview layer: the head renders both eyes at once into the layer's target
        const head = new FreeCamera("head", new Vector3(0, 0, -5), scene);
        head.cameraRigMode = Camera.RIG_MODE_CUSTOM;
        head._rigCameras = ["left", "right"].map((eye, index) => {
            const camera = new TargetCamera(eye, new Vector3(index ? 0.032 : -0.032, 0, -5), scene);
            camera.isRigCamera = true;
            camera.rigParent = head;
            camera._isRightCamera = eye === "right";
            return camera;
        });
        // a WebXR multiview layer's target
        head.outputRenderTarget = target;
        target._usedOnlyAsCameraOutput = true;
        head._renderingMultiview = true;
        scene.activeCamera = head;
        // rendered by the render target's pass only, which selects its LOD level
        const mesh = CreateBox("lod", { size: 1 }, scene);
        mesh.material = new StandardMaterial("material", scene);
        mesh.addLODLevel(1000, null);
        scene.removeMesh(mesh);
        const background = new RenderTargetTexture("background", 32, scene);
        background.renderList = [mesh];
        head.customRenderTargets.push(background);
        let image = 0;
        mesh.onLODLevelSelection = () => {
            if (replaced) {
                // another image of the layer's swapchain
                image++;
                wrapper._colorTextureArray = { name: `color${image}` } as WebGLTexture;
                wrapper._depthStencilTextureArray = { name: `depth${image}` } as WebGLTexture;
            }
            engine.setColorWrite(false);
            engine.enableScissor(1, 2, 3, 4);
            target._bindFrameBuffer();
            events.push(`paint ${Bound()}: color writes ${engine.getColorWrite()}, scissor ${Scissor()}`);
            engine.disableScissor();
            engine.setColorWrite(true);
            engine.bindFramebuffer(background.renderTarget!);
        };

        for (let frame = 0; frame < 3; frame++) {
            events.length = 0;
            scene.render();
            engine.endFrame();
            if (frame === 0) {
                continue;
            }
            const clear = "clear views: color true, depth true, stencil true, color writes true, scissor none";
            const paint = "paint views: color writes false, scissor 1 2 3 4";
            expect(events).toEqual(
                replaced ? [`attach color color${frame + 1}, views 0 to 1`, `attach depth/stencil depth${frame + 1}, views 0 to 1`, clear, paint] : [clear, paint]
            );
        }
        expect(engine._onFramebufferBound).toBeNull();
    });
});
