import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { type MultiRenderTarget } from "core/Materials/Textures/multiRenderTarget";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { ThinTexture } from "core/Materials/Textures/thinTexture";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer";
import { Vector3 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { CreateSphere } from "core/Meshes/Builders/sphereBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { type PrePassRenderer } from "core/Rendering/prePassRenderer";
import { Scene } from "core/scene";

import "core/Engines/Extensions/engine.multiview";
import "core/Engines/Extensions/engine.multiRender";
import "core/Rendering/geometryBufferRendererSceneComponent";
import "core/Shaders/openpbr.fragment";
import "core/Shaders/openpbr.vertex";
import "core/Shaders/geometry.fragment";
import "core/Shaders/geometry.vertex";

// The screen space subsurface scattering of OpenPBRMaterial convolves the irradiance the geometry buffer holds around each fragment. With
// a stereo rig, each eye convolves the irradiance of its own view: the geometry buffer renders the view of each eye, and the material maps
// the fragments of each eye (in its viewport) to the view of the eye in the geometry buffer.
describe("OpenPBRMaterial subsurface scattering with stereo rigs", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 128, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        // multi render targets, which NullEngine does not create
        engine.getCaps().maxDrawBuffers = 8;
        engine.getCaps().drawBuffersExtension = true;
        // the convolution reads the geometry buffer with texelFetch, which WebGL 1 does not have
        engine._webGLVersion = 2;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(
                Array.from({ length: options.textureCount! + (options.generateDepthTexture ? 1 : 0) }, () => {
                    const texture = new InternalTexture(engine, InternalTextureSource.MultiRenderTarget);
                    texture.width = target.width;
                    texture.height = target.height;
                    texture.isReady = true;
                    return texture;
                })
            );
            return target;
        });
        vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation((target, isCube, onBeforeUnbind) => engine.unBindFramebuffer(target, isCube, onBeforeUnbind));
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const createScene = () => {
        const geometryBuffer = scene.enableGeometryBufferRenderer()!;
        geometryBuffer.enableIrradiance = true;
        geometryBuffer.enableScreenspaceDepth = true;
        const material = new OpenPBRMaterial("skin", scene);
        material.subsurfaceWeight = 1;
        const sphere = CreateSphere("sphere", { diameter: 1 }, scene);
        sphere.position.z = 3;
        sphere.material = material;
        return { geometryBuffer, material, sphere };
    };

    const createRig = (multiview: boolean) => {
        const head = new FreeCamera("head", Vector3.Zero(), scene);
        head.cameraRigMode = Camera.RIG_MODE_CUSTOM;
        const eyes = [-0.032, 0.032].map((x, index) => {
            const eye = new TargetCamera(`eye${index}`, new Vector3(x, 0, 0), scene);
            eye.isRigCamera = true;
            eye.rigParent = head;
            if (!multiview) {
                // side by side
                eye.viewport = new Viewport(index * 0.5, 0, 0.5, 1);
            }
            return eye;
        });
        head._rigCameras.push(...eyes);
        if (multiview) {
            head.outputRenderTarget = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
            head._renderingMultiview = true;
        }
        scene.activeCamera = head;
        return { head, eyes };
    };

    const defines = (mesh: Mesh) => (mesh.subMeshes[0].effect?.defines ?? "").split("\n").map((line) => line.trim());

    // the viewports and the right eye's textures bound for each pass drawing the sphere
    const recordBindings = (material: OpenPBRMaterial) => {
        const bindings: { camera: string; fragmentViewport: number[]; textureViewport: number[]; irradianceR?: unknown; depthR?: unknown }[] = [];
        const ubo = material.getEffect() ? material["_uniformBuffer"] : material["_uniformBuffer"];
        const updateFloat4 = ubo.updateFloat4;
        let current: (typeof bindings)[number] | null = null;
        vi.spyOn(ubo, "updateFloat4").mockImplementation((name: string, x: number, y: number, z: number, w: number) => {
            if (name === "sssFragmentViewport") {
                current = { camera: scene.activeCamera!.name, fragmentViewport: [x, y, z, w], textureViewport: [] };
                bindings.push(current);
            } else if (name === "sssTextureViewport" && current) {
                current.textureViewport = [x, y, z, w];
            }
            updateFloat4.call(ubo, name, x, y, z, w);
        });
        const setTexture = ubo.setTexture;
        vi.spyOn(ubo, "setTexture").mockImplementation((name: string, texture: any) => {
            if (current && name === "sceneIrradianceSamplerR") {
                current.irradianceR = texture?.getInternalTexture();
            } else if (current && name === "sceneDepthSamplerR") {
                current.depthR = texture?.getInternalTexture();
            }
            setTexture.call(ubo, name, texture);
        });
        return bindings;
    };

    const render = async () => {
        await scene.whenReadyAsync();
        scene.render();
    };

    const textureOf = (geometryBuffer: GeometryBufferRenderer, eye: number, type: number) =>
        geometryBuffer.getGBuffer()._getEyeTarget(eye)!.textures![geometryBuffer.getTextureIndex(type)];

    it("convolves the view of the camera in the whole geometry buffer for a camera rendering a single view", async () => {
        const { material, sphere } = createScene();
        scene.activeCamera = new FreeCamera("camera", Vector3.Zero(), scene);
        await render();
        const bindings = recordBindings(material);
        scene.render();

        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");
        expect(defines(sphere)).not.toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS");
        // the fragments and the geometry buffer cover the render target: the coordinates of a fragment are its texel in the geometry buffer
        expect(bindings).toEqual([{ camera: "camera", fragmentViewport: [0, 0, 128, 64], textureViewport: [0, 0, 1, 1] }]);
    });

    it("adds the direct light to the irradiance of a geometry buffer renderer that is no longer the scene's", async () => {
        const { geometryBuffer: legacy, material, sphere } = createScene();
        scene.activeCamera = new FreeCamera("camera", Vector3.Zero(), scene);
        const gBufferTexture = (geometryBuffer: GeometryBufferRenderer, type: number) => geometryBuffer.getGBuffer().textures[geometryBuffer.getTextureIndex(type)];
        // the legacy geometry buffer keeps rendering the irradiance bound to the material
        scene.customRenderTargets.push(legacy.getGBuffer());
        const legacyIrradiance = gBufferTexture(legacy, GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE);
        material.sssIrradianceTexture = legacyIrradiance;
        material.sssDepthTexture = gBufferTexture(legacy, GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE);
        await render();
        const legacyEffect = sphere.subMeshes[0].effect;
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");

        const current = new GeometryBufferRenderer(scene);
        current.enableIrradiance = true;
        current.enableScreenspaceDepth = true;
        scene.geometryBufferRenderer = current;
        expect(scene.geometryBufferRenderer).toBe(current);
        await render();
        // the irradiance bound still holds the environment lighting only
        expect(sphere.subMeshes[0].effect).toBe(legacyEffect);
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");

        // an irradiance that includes the direct light, as the prepass and the frame graph render it
        const irradiance = new InternalTexture(engine, InternalTextureSource.RenderTarget);
        irradiance.isReady = true;
        material.sssIrradianceTexture = new ThinTexture(irradiance);
        await render();
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");
        expect(defines(sphere)).not.toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");

        // the irradiance of the scene's renderer, resolved, then created again with another layout
        material.sssIrradianceTexture = null;
        material.sssDepthTexture = null;
        await render();
        expect(material.sssIrradianceTexture).toBe(gBufferTexture(current, GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE));
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");
        const replaced = material.sssIrradianceTexture;
        current.enablePosition = true;
        await render();
        expect(material.sssIrradianceTexture).not.toBe(replaced);
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");

        // a disposed renderer renders its irradiance no more
        expect(GeometryBufferRenderer._IsIrradianceWithoutDirectLight(legacyIrradiance)).toBe(true);
        legacy.dispose();
        expect(GeometryBufferRenderer._IsIrradianceWithoutDirectLight(legacyIrradiance)).toBe(false);
    });

    it("adds the direct light to the irradiance of a geometry buffer whose textures were created again", async () => {
        const { geometryBuffer, material, sphere } = createScene();
        scene.activeCamera = new FreeCamera("camera", Vector3.Zero(), scene);
        await render();
        const irradiance = material.sssIrradianceTexture;
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");

        // the same layout, in textures created again
        const gBuffer = geometryBuffer.getGBuffer();
        gBuffer.updateCount(gBuffer.count);
        expect(material.sssIrradianceTexture).not.toBe(irradiance);
        await render();
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");
    });

    it("adds the direct light to the irradiance of a geometry buffer renderer of another scene of the engine", async () => {
        const otherScene = new Scene(engine);
        const other = otherScene.enableGeometryBufferRenderer()!;
        other.enableIrradiance = true;
        other.enableScreenspaceDepth = true;
        const otherIrradiance = other.getGBuffer().textures[other.getTextureIndex(GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE)];
        // the scene of the material has no geometry buffer renderer
        const material = new OpenPBRMaterial("skin", scene);
        material.subsurfaceWeight = 1;
        const sphere = CreateSphere("sphere", { diameter: 1 }, scene);
        sphere.position.z = 3;
        sphere.material = material;
        scene.activeCamera = new FreeCamera("camera", Vector3.Zero(), scene);
        material.sssIrradianceTexture = otherIrradiance;
        material.sssDepthTexture = other.getGBuffer().textures[other.getTextureIndex(GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE)];
        await render();
        expect(scene.geometryBufferRenderer).toBeFalsy();
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");

        // an irradiance that includes the direct light
        const irradiance = new InternalTexture(engine, InternalTextureSource.RenderTarget);
        irradiance.isReady = true;
        material.sssIrradianceTexture = new ThinTexture(irradiance);
        await render();
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");
        expect(defines(sphere)).not.toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");

        // disposing the other scene disposes its renderer
        expect(GeometryBufferRenderer._IsIrradianceWithoutDirectLight(otherIrradiance)).toBe(true);
        otherScene.dispose();
        expect(GeometryBufferRenderer._IsIrradianceWithoutDirectLight(otherIrradiance)).toBe(false);
    });

    it("indexes the irradiance of a geometry buffer renderer only while the renderer renders it", () => {
        const { geometryBuffer } = createScene();
        const textureOf = (gBuffer: MultiRenderTarget, type: number) => gBuffer.textures[geometryBuffer.getTextureIndex(type)];
        const rendered = (texture: ThinTexture) => GeometryBufferRenderer._IsIrradianceWithoutDirectLight(texture);

        // the irradiance only, not the other outputs
        const first = textureOf(geometryBuffer.getGBuffer(), GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE);
        expect(rendered(first)).toBe(true);
        expect(rendered(textureOf(geometryBuffer.getGBuffer(), GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE))).toBe(false);

        // disabled, then enabled again in another geometry buffer
        geometryBuffer.enableIrradiance = false;
        expect(rendered(first)).toBe(false);
        expect(geometryBuffer.getGBuffer().textures.some(rendered)).toBe(false);
        geometryBuffer.enableIrradiance = true;
        const second = textureOf(geometryBuffer.getGBuffer(), GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE);
        expect(second).not.toBe(first);
        expect(rendered(second)).toBe(true);

        // linked to the prepass, which renders the irradiance with the direct light
        const unlinked = geometryBuffer.getGBuffer();
        geometryBuffer._linkPrePassRenderer({} as PrePassRenderer);
        expect(rendered(second)).toBe(false);
        // unlinked, in another geometry buffer; the one it leaves behind indexes nothing when its textures are created again
        geometryBuffer._unlinkPrePassRenderer();
        const third = textureOf(geometryBuffer.getGBuffer(), GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE);
        expect(rendered(third)).toBe(true);
        unlinked.updateCount(unlinked.count);
        expect(rendered(textureOf(unlinked, GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE))).toBe(false);
        expect(rendered(third)).toBe(true);

        // the geometry buffer disposed on its own
        geometryBuffer.getGBuffer().dispose();
        expect(rendered(third)).toBe(false);

        // the renderer disposed, even if its geometry buffer creates its textures again
        geometryBuffer.enableIrradiance = true;
        const gBuffer = geometryBuffer.getGBuffer();
        expect(rendered(textureOf(gBuffer, GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE))).toBe(true);
        geometryBuffer.dispose();
        expect(rendered(textureOf(gBuffer, GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE))).toBe(false);
        gBuffer.updateCount(gBuffer.count);
        expect(rendered(textureOf(gBuffer, GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE))).toBe(false);
    });

    it("convolves the view of each eye of a side by side rig in the geometry buffer of the eye", async () => {
        const { geometryBuffer, material, sphere } = createScene();
        createRig(false);
        const passes: string[] = [];
        geometryBuffer.getGBuffer().onBeforeRenderObservable.add(() => passes.push(scene.activeCamera!.name));
        await render();
        passes.length = 0;
        const bindings = recordBindings(material);
        scene.render();

        // the geometry buffer renders the view of each eye, before the eye renders
        expect(passes).toEqual(["eye0", "eye1"]);
        // each eye renders in its half of the render target, and the geometry buffer holds its view in the whole texture
        expect(bindings).toEqual([
            { camera: "eye0", fragmentViewport: [0, 0, 64, 64], textureViewport: [0, 0, 1, 1] },
            { camera: "eye1", fragmentViewport: [64, 0, 64, 64], textureViewport: [0, 0, 1, 1] },
        ]);
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");
    });

    it("convolves the view of each eye in the geometry buffer of the eye with multiview", async () => {
        const { geometryBuffer, material, sphere } = createScene();
        createRig(true);
        await render();
        const bindings = recordBindings(material);
        scene.render();

        expect(defines(sphere)).toContain("#define MULTIVIEW");
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");
        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS");
        // both eyes in the whole of their layers; the right eye samples the geometry buffer of the right eye
        expect(bindings).toEqual([
            {
                camera: "head",
                fragmentViewport: [0, 0, 64, 64],
                textureViewport: [0, 0, 1, 1],
                irradianceR: textureOf(geometryBuffer, 1, 7),
                depthR: textureOf(geometryBuffer, 1, 5),
            },
        ]);
        expect(bindings[0].irradianceR).not.toBe(textureOf(geometryBuffer, 0, 7));
    });

    it("does not convolve with multiview a geometry buffer holding the view of the left eye only", async () => {
        const { geometryBuffer, sphere } = createScene();
        geometryBuffer.getGBuffer()._renderEyeTargetsInMultiview = false;
        createRig(true);
        await render();

        expect(defines(sphere)).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");
        expect(defines(sphere)).not.toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS");
    });
});
