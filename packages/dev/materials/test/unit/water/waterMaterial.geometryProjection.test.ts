/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import "core/Engines/Extensions/engine.multiRender";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer";
import "core/Rendering/geometryBufferRendererSceneComponent";
import { Scene } from "core/scene";
import "core/Shaders/geometry.vertex";
import "core/Shaders/geometry.fragment";
import { FurMaterial } from "materials/fur/furMaterial";
import { LavaMaterial } from "materials/lava/lavaMaterial";
import { WaterMaterial } from "materials/water/waterMaterial";

describe("WaterMaterial geometry-buffer projection sync", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        engine.getCaps().maxDrawBuffers = 8;
        engine.getCaps().drawBuffersExtension = true;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(
                Array.from(
                    { length: (options.textureCount ?? 1) + (options.generateDepthTexture ? 1 : 0) },
                    () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget)
                )
            );
            return target;
        });
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("keeps GeometryBufferRenderer projection in sync with the frozen WaterMaterial color effect and updates after unfreeze", async () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        const renderer = new GeometryBufferRenderer(scene);
        const mesh = CreatePlane("water", { size: 1 }, scene);
        const subMesh = mesh.subMeshes[0];
        const water = new WaterMaterial("waterMat", scene);
        water.useWorldCoordinatesForWaveDeformation = true;
        mesh.material = water;

        const gbrPassId = renderer.getGBuffer().renderPassId;
        const colorPassId = camera.renderPassId ?? Constants.RENDERPASS_MAIN;

        const checkColorReady = async () => {
            const prevPassId = engine.currentRenderPassId;
            try {
                scene.incrementRenderId();
                engine.currentRenderPassId = colorPassId;
                await vi.waitFor(() => expect(water.isReadyForSubMesh(mesh, subMesh, false)).toBe(true));
            } finally {
                engine.currentRenderPassId = prevPassId;
            }
        };

        const checkGbrDefines = async () => {
            const prevPassId = engine.currentRenderPassId;
            try {
                engine.currentRenderPassId = gbrPassId;
                await vi.waitFor(() => expect(renderer.isReady(subMesh, false)).toBe(true));
                return subMesh._getDrawWrapper(gbrPassId)?.defines ?? "";
            } finally {
                engine.currentRenderPassId = prevPassId;
            }
        };

        try {
            // Compile world-space effect, then freeze and lock it by running one readiness check while frozen.
            await checkColorReady();
            water.freeze();
            await checkColorReady();
            expect(await checkGbrDefines()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            // Toggling useWorldCoordinatesForWaveDeformation while frozen keeps the compiled world-space color effect;
            // GeometryBufferRenderer must continue using world-space projection until unfreeze.
            water.useWorldCoordinatesForWaveDeformation = false;
            await checkColorReady();
            expect((subMesh._getDrawWrapper(colorPassId)?.defines as any)?.USE_WORLD_COORDINATES).toBe(true);
            expect(await checkGbrDefines()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            // After unfreezing, the color pass recompiles in local-space and GeometryBufferRenderer switches to PROJECT_WORLD_VIEW_PROJECTION.
            water.unfreeze();
            await checkColorReady();
            expect((subMesh._getDrawWrapper(colorPassId)?.defines as any)?.USE_WORLD_COORDINATES).toBe(false);
            expect(await checkGbrDefines()).toContain("#define PROJECT_WORLD_VIEW_PROJECTION");
        } finally {
            renderer.dispose();
        }
    });

    it("enables PROJECT_WORLD_VIEW_PROJECTION in GeometryBufferRenderer for matrix-first FurMaterial and LavaMaterial", async () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        const renderer = new GeometryBufferRenderer(scene);
        const gbrPassId = renderer.getGBuffer().renderPassId;

        const checkGbrDefines = async (subMesh: ReturnType<typeof CreatePlane>["subMeshes"][number]) => {
            const prevPassId = engine.currentRenderPassId;
            try {
                engine.currentRenderPassId = gbrPassId;
                await vi.waitFor(() => expect(renderer.isReady(subMesh, false)).toBe(true));
                return subMesh._getDrawWrapper(gbrPassId)?.defines ?? "";
            } finally {
                engine.currentRenderPassId = prevPassId;
            }
        };

        try {
            const furMesh = CreatePlane("fur", { size: 1 }, scene);
            furMesh.material = new FurMaterial("furMat", scene);
            expect(await checkGbrDefines(furMesh.subMeshes[0])).toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            const lavaMesh = CreatePlane("lava", { size: 1 }, scene);
            lavaMesh.material = new LavaMaterial("lavaMat", scene);
            expect(await checkGbrDefines(lavaMesh.subMeshes[0])).toContain("#define PROJECT_WORLD_VIEW_PROJECTION");
        } finally {
            renderer.dispose();
        }
    });
});
