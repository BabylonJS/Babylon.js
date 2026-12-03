import { NullEngine } from "core/Engines/nullEngine";
import { Constants } from "core/Engines/constants";
import { ShaderStore } from "core/Engines/shaderStore";
import { WebGPUEngine } from "core/Engines/webgpuEngine";
import { GaussianSplattingDebugMaterialPlugin } from "core/Materials/GaussianSplatting/gaussianSplattingDebugMaterialPlugin";
import { GaussianSplattingSolidColorMaterialPlugin } from "core/Materials/GaussianSplatting/gaussianSplattingSolidColorMaterialPlugin";
import { GaussianSplattingSizeMaterialPlugin } from "core/Materials/GaussianSplatting/gaussianSplattingSizeMaterialPlugin";
import { GaussianSplattingOverdrawMaterialPlugin } from "core/Materials/GaussianSplatting/gaussianSplattingOverdrawMaterialPlugin";
import { GaussianSplattingGpuPickingMaterialPlugin } from "core/Materials/GaussianSplatting/gaussianSplattingGpuPickingMaterialPlugin";
import { MaterialPluginBase } from "core/Materials/materialPluginBase";
import { ComputeShader } from "core/Compute/computeShader";
import "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { GaussianSplattingMaterial } from "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { Material } from "core/Materials/material";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import type { SubMesh } from "core/Meshes/subMesh";
import type { UniformBuffer } from "core/Materials/uniformBuffer";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { GaussianSplattingMeshBase } from "core/Meshes/GaussianSplatting/gaussianSplattingMeshBase";
import { GaussianSplattingCompoundMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingCompoundMesh";
import { GaussianPointSplattingRenderer } from "core/Meshes/GaussianSplatting/gaussianPointSplattingRenderer";
import { GaussianPointSplattingController } from "core/Meshes/GaussianSplatting/gaussianPointSplattingController";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import "core/Rendering/depthRendererSceneComponent";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Color3 } from "core/Maths/math.color";
import { Plane } from "core/Maths/math.plane";
import { FreeCamera } from "core/Cameras/freeCamera";
import { FromHalfFloat } from "core/Misc/halfFloat";
import { Logger } from "core/Misc/logger";
import { Scene } from "core/scene";
import { describe, expect, it, onTestFinished, vi } from "vitest";

/**
 * Installs a point-splatting controller on a mesh without enabling a mode (no WebGPU engine needed).
 * @param mesh the mesh to attach a controller to
 * @returns the installed controller
 */
function CreateController(mesh: GaussianSplattingMesh): GaussianPointSplattingController {
    const controller = new GaussianPointSplattingController(mesh);
    mesh["_pointController"] = controller;
    return controller;
}

/**
 * Creates a color-mode controller whose mock renderer starts at the given accumulation generation.
 * The scene and engine are disposed when the test finishes.
 * @param generation the initial accumulation generation
 * @returns the mesh, its controller and the mock renderer
 */
function CreateAutoScaleSetup(generation: number): { mesh: GaussianSplattingMesh; controller: GaussianPointSplattingController; renderer: GaussianPointSplattingRenderer } {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const mesh = new GaussianSplattingMesh("splat", null, scene);
    const controller = CreateController(mesh);
    const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
    renderer["_accumGeneration"] = generation;
    controller["_renderer"] = renderer;
    controller["_colorMode"] = true;
    onTestFinished(() => {
        controller["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });
    return { mesh, controller, renderer };
}

describe("GaussianSplattingMesh point-splatting settings", () => {
    it("commits reloaded classic atlas data without posting a deferred point-color sort", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -3), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        mesh.disableDepthSort = true;
        mesh.updateData(new ArrayBuffer(32));
        mesh["_disableDepthSort"] = false;
        let sortRequired = false;
        mesh["_isSortRequired"] = () => sortRequired;
        const post = vi.fn();
        mesh["_worker"] = { postMessage: post, terminate: vi.fn() } as Worker;
        const upload = vi.fn();
        mesh["_updateSubTextures"] = upload;
        const cameraMesh = mesh["_cameraViewInfos"].get(camera.uniqueId)!.mesh;
        const indexUpdate = vi.spyOn(cameraMesh, "thinInstanceBufferUpdated");
        const data = new ArrayBuffer(32);
        new Float32Array(data)[0] = 2;
        new Uint8Array(data)[27] = 64;
        mesh.updateData(data);
        expect(mesh["_delayedTextureUpdate"]).toBeNull();
        expect(upload).toHaveBeenCalledTimes(1);
        expect(upload.mock.calls[0][0][0]).toBe(2);
        expect(upload.mock.calls[0][3][3]).toBe(64);
        expect(indexUpdate).toHaveBeenCalledWith("splatIndex");
        expect(post.mock.calls.some(([message]) => message.command === "sort")).toBe(false);
        expect(mesh["_forcedSortPending"]).toBe(true);

        sortRequired = true;
        upload.mockClear();
        mesh.updateData(data.slice(0));
        expect(mesh["_delayedTextureUpdate"]).not.toBeNull();
        expect(upload).not.toHaveBeenCalled();
        expect(post.mock.calls.some(([message]) => message.command === "sort")).toBe(true);
        scene.dispose();
        engine.dispose();
    });

    it("copies current source draw state to the color compositor on every draw", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const material = mesh.material!;
        const controller = CreateController(mesh);
        controller["_colorMode"] = true;
        controller["_enableColorBlit"]();
        controller["_runCompute"] = () => {
            controller["_resultReady"] = true;
        };
        engine.currentRenderPassId = camera.renderPassId;
        const blit = controller["_blit"]!;
        const blitMesh = controller["_blitMesh"]!;
        vi.spyOn(blit, "isReady").mockReturnValue(true);
        const draw = vi.spyOn(blitMesh, "render").mockImplementation(() => {
            expect(blit.disableColorWrite).toBe(material.disableColorWrite);
            expect(blit.disableDepthWrite).toBe(material.disableDepthWrite);
            expect(blit.forceDepthWrite).toBe(material.forceDepthWrite);
            expect(blit.depthFunction).toBe(material.depthFunction);
            expect(blit.zOffset).toBe(material.zOffset);
            expect(blit.zOffsetUnits).toBe(material.zOffsetUnits);
            expect(blit.stencil.serialize()).toEqual(material.stencil.serialize());
            return blitMesh;
        });
        material.stencil.enabled = true;
        material.stencil.func = Constants.EQUAL;
        material.stencil.funcRef = 7;
        material.stencil.funcMask = 0x0f;
        material.stencil.mask = 0xf0;
        material.stencil.opStencilFail = Constants.ZERO;
        material.stencil.opDepthFail = Constants.INCR;
        material.stencil.opStencilDepthPass = Constants.KEEP;
        material.stencil.backFunc = Constants.NOTEQUAL;
        material.stencil.backOpStencilFail = Constants.REPLACE;
        material.stencil.backOpDepthFail = Constants.DECR;
        material.stencil.backOpStencilDepthPass = Constants.INVERT;
        material.disableColorWrite = true;
        material.disableDepthWrite = true;
        material.forceDepthWrite = true;
        material.depthFunction = Constants.GREATER;
        material.zOffset = 2;
        material.zOffsetUnits = 3;
        expect(controller.drawColorPass(true)).toBe(true);
        material.stencil.reset();
        material.disableColorWrite = false;
        material.disableDepthWrite = false;
        material.forceDepthWrite = false;
        material.depthFunction = 0;
        material.zOffset = 0;
        material.zOffsetUnits = 0;
        expect(controller.drawColorPass(true)).toBe(true);
        expect(draw).toHaveBeenCalledTimes(2);
        scene.dispose();
        engine.dispose();
    });

    it("renders compute-owned passes without waiting for or posting worker sorts", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -3), scene);
        camera.setTarget(Vector3.Zero());
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        mesh.disableDepthSort = true;
        mesh.updateData(new ArrayBuffer(32));
        const controller = CreateController(mesh);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        vi.spyOn(renderer, "supportsWorkload").mockReturnValue(true);
        controller["_renderer"] = renderer;
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_runCompute"] = vi.fn();
        mesh["_disableDepthSort"] = false;
        mesh["_readyToDisplay"] = false;
        const post = vi.fn();
        mesh["_worker"] = { postMessage: post, terminate: vi.fn() } as Worker;
        const before = vi.fn();
        const after = vi.fn();
        mesh.onBeforeRenderObservable.add(before);
        mesh.onAfterRenderObservable.add(after);
        const depth = scene.enableDepthRenderer(camera);
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        engine.currentRenderPassId = camera.renderPassId;
        expect(mesh.isReady(true)).toBe(true);
        mesh["_cameraViewInfos"].get(camera.uniqueId)!.splatIndexBufferSet = false;
        mesh["_canPostToWorker"] = false;
        mesh.render(mesh.subMeshes[0], true);
        camera.position.x = 1;
        camera.computeWorldMatrix(true);
        mesh._postToWorker(true);
        expect(mesh.isReady(true)).toBe(true);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        mesh.render(mesh.subMeshes[0], false);
        expect(post).not.toHaveBeenCalled();
        expect(before).toHaveBeenCalledTimes(2);
        expect(after).toHaveBeenCalledTimes(2);
        expect(mesh["_hasRenderedOnce"]).toBe(false);
        // Compute passes leave the worker gate to the in-flight sort instead of reopening it.
        expect(mesh["_canPostToWorker"]).toBe(false);

        mesh.setMaterialForRenderPass(engine.currentRenderPassId, mesh.material!);
        expect(controller.handlesCurrentPass).toBe(false);
        mesh.setMaterialForRenderPass(engine.currentRenderPassId, undefined);

        // The depth renderer's own classic GS depth material does not displace the point depth path.
        depth["_ensureGaussianSplattingDepthMaterial"](mesh, engine.currentRenderPassId);
        expect(mesh.getMaterialForRenderPass(engine.currentRenderPassId)).toBeTruthy();
        expect(controller.handlesCurrentPass).toBe(true);
        controller["_depthMode"] = false;
        expect(controller.handlesCurrentPass).toBe(false);
        controller["_depthMode"] = true;
        mesh.setMaterialForRenderPass(engine.currentRenderPassId, undefined);

        // Once the in-flight sort lands, a forced sort (new data or parts) requested during a compute-owned
        // pass is deferred, not posted, and keeps the sort unsettled until a classic pass runs it.
        mesh["_canPostToWorker"] = true;
        mesh["_readyToDisplay"] = true;
        expect(controller.handlesCurrentPass).toBe(true);
        mesh._postToWorker(true);
        expect(post).not.toHaveBeenCalled();
        expect(mesh._isDepthSortSettled).toBe(false);

        // Other passes retain the classic worker path; the deferred sort runs even without camera changes.
        engine.currentRenderPassId = 12345;
        expect(controller.handlesCurrentPass).toBe(false);
        mesh._postToWorker();
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith(expect.objectContaining({ command: "sort" }), expect.any(Array));
        expect(mesh["_forcedSortPending"]).toBe(false);
        mesh["_readyToDisplay"] = false;
        expect(mesh.isReady(false)).toBe(false);
        // Shader loading is cleanup, not a one-second performance requirement on busy CI workers.
        await vi.dynamicImportSettled();
        expect(depth["_shadersLoaded"]).toBe(true);
        controller["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });

    it("clears a deferred compound sort when depth sorting is disabled without masking readiness", () => {
        const engine = new NullEngine();
        engine.getCaps().maxVertexUniformVectors = 256;
        engine.getCaps().maxTextureSize = 16;
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -3), scene);
        const source = new GaussianSplattingMesh("source", null, scene);
        source.disableDepthSort = true;
        source.updateData(new ArrayBuffer(32));
        const mesh = new GaussianSplattingCompoundMesh("compound", null, scene);
        mesh.disableDepthSort = true;
        const proxy = mesh.addPart(source);
        proxy.computeWorldMatrix(true);
        const controller = CreateController(mesh);
        controller["_colorMode"] = true;
        mesh["_disableDepthSort"] = false;
        mesh["_readyToDisplay"] = true;
        mesh["_sortIsDirty"] = false;
        mesh["_canPostToWorker"] = true;
        mesh["_forcedSortPending"] = false;
        const post = vi.fn();
        const terminate = vi.fn();
        mesh["_worker"] = { postMessage: post, terminate } as Worker;
        engine.currentRenderPassId = camera.renderPassId;
        expect(mesh._isDepthSortSettled).toBe(true);
        proxy.position.x = 1;
        proxy.computeWorldMatrix(true);
        expect(mesh["_forcedSortPending"]).toBe(true);
        expect(mesh._isDepthSortSettled).toBe(false);
        expect(post.mock.calls.some(([message]) => message.command === "sort")).toBe(false);
        mesh.disableDepthSort = true;
        expect(terminate).toHaveBeenCalledOnce();
        expect(mesh["_forcedSortPending"]).toBe(false);
        expect(mesh._isDepthSortSettled).toBe(true);
        mesh._postToWorker(true);
        expect(mesh._isDepthSortSettled).toBe(true);
        mesh["_readyToDisplay"] = false;
        expect(mesh._isDepthSortSettled).toBe(false);
        mesh["_readyToDisplay"] = true;
        mesh["_sortIsDirty"] = true;
        expect(mesh._isDepthSortSettled).toBe(false);
        mesh["_sortIsDirty"] = false;
        mesh["_canPostToWorker"] = false;
        expect(mesh._isDepthSortSettled).toBe(false);
        scene.dispose();
        engine.dispose();
    });

    it("registers the compute and blit shaders through the public mesh entry point", () => {
        expect(WebGPUEngine.prototype.createComputeContext).toBeTypeOf("function");
        for (const name of [
            "gpsPreprocessComputeShader",
            "gpsScanBlocksComputeShader",
            "gpsScanSumsComputeShader",
            "gpsScanAddComputeShader",
            "gpsPartitionComputeShader",
            "gpsSplatComputeShader",
            "gpsResolveComputeShader",
            "gpsHiZBuildComputeShader",
            "gaussianPointSplattingBlitVertexShader",
            "gaussianPointSplattingBlitPixelShader",
            "gaussianPointSplattingDepthBlitPixelShader",
        ]) {
            expect(ShaderStore.ShadersStoreWGSL[name]).toBeDefined();
        }
    });

    it("exposes completed point-render progress without exposing renderer internals", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        renderer["_frameIndex"] = 12;
        renderer["_accumGeneration"] = 3;
        renderer["_upsampleN"] = 2;

        expect(mesh.pointSplattingProgress).toBeNull();
        controller["_renderer"] = renderer;
        controller["_colorMode"] = true;
        expect(mesh.pointSplattingProgress).toBeNull();
        controller["_resultReady"] = true;
        controller["_progressReady"] = true;
        controller["_progressFrameCount"] = 12;
        controller["_progressGeneration"] = 3;
        controller["_progressCycleLength"] = 4;
        expect(mesh.pointSplattingProgress).toEqual({
            renderedFrameCount: 12,
            accumulationVersion: 3,
            pixelCycleLength: 4,
        });

        // An unrendered reset must not pair a new generation with the previous counters.
        mesh.pointSplattingRenderScale = 0.5;
        expect(renderer.accumulationVersion).toBe(4);
        expect(mesh.pointSplattingProgress).toEqual({
            renderedFrameCount: 12,
            accumulationVersion: 3,
            pixelCycleLength: 4,
        });

        // Frame start invalidates the compute result, but progress stays readable until the next compute runs.
        const streaming = vi.spyOn(mesh, "_pointStreamingUnsupported", "get").mockReturnValue(true);
        controller["_ensureCompute"]();
        streaming.mockRestore();
        scene.onBeforeRenderObservable.notifyObservers(scene);
        expect(controller["_resultReady"]).toBe(false);
        expect(mesh.pointSplattingProgress).toEqual({
            renderedFrameCount: 12,
            accumulationVersion: 3,
            pixelCycleLength: 4,
        });

        controller["_renderer"] = null;
        controller.dispose();
        expect(controller["_progressReady"]).toBe(false);
        scene.dispose();
        engine.dispose();
    });

    it("sizes accumulation to the camera's first post-process or output target", () => {
        const engine = new NullEngine({ renderWidth: 400, renderHeight: 200 });
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        scene.activeCamera = camera;
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);

        const size = controller["_getOutputSize"]();
        expect(size).toEqual({ width: 400, height: 200 });
        expect(controller["_getOutputSize"]()).toBe(size);

        const lowResScene = new PassPostProcess("lowResScene", 0.5, camera);
        lowResScene.activate(camera);
        expect(controller["_getOutputSize"]()).toEqual({ width: 200, height: 100 });
        scene.postProcessesEnabled = false;
        expect(controller["_getOutputSize"]()).toEqual({ width: 400, height: 200 });
        scene.postProcessesEnabled = true;
        lowResScene.dispose();
        expect(controller["_getOutputSize"]()).toEqual({ width: 400, height: 200 });

        camera.outputRenderTarget = new RenderTargetTexture("target", 200, scene);
        expect(controller["_getOutputSize"]()).toEqual({ width: 200, height: 200 });
        camera.outputRenderTarget.dispose();
        camera.outputRenderTarget = null;
        expect(controller["_getOutputSize"]()).toEqual({ width: 400, height: 200 });

        scene.dispose();
        engine.dispose();
    });

    it("reuses debug part data until settings, part count or the clipping box change", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const material = new GaussianSplattingMaterial("splat", scene);
        const debug = new GaussianSplattingDebugMaterialPlugin(material);

        const first = debug.getResolvedPartData(2, engine);
        expect(debug.getResolvedPartData(2, engine)).toBe(first);
        expect(debug.getResolvedPartData(1, engine)).not.toBe(first);
        debug.opacityScale = 0.5;
        const changed = debug.getResolvedPartData(2, engine);
        expect(changed).not.toBe(first);
        expect(changed.data).not.toEqual(first.data);

        debug.clippingBox = { min: new Vector3(-1, -1, -1), max: new Vector3(1, 1, 1) };
        const boxed = debug.getResolvedPartData(1, engine);
        expect(boxed.data[0]).toBe(-1);
        debug.clippingBox.min.x = 5;
        const updated = debug.getResolvedPartData(1, engine);
        expect(updated).not.toBe(boxed);
        expect(updated.data[0]).toBe(5);
        expect(debug.getResolvedPartData(1, engine)).toBe(updated);
        // Fractional values must compare equal to their own snapshot.
        debug.clippingBox.max.y = 0.1;
        const fractional = debug.getResolvedPartData(1, engine);
        expect(fractional).not.toBe(updated);
        expect(debug.getResolvedPartData(1, engine)).toBe(fractional);

        scene.dispose();
        engine.dispose();
    });

    it("stores opacity ranges in raw units and rebuilds them only when a part scale changes", () => {
        const engine = new NullEngine();
        engine.getCaps().maxVertexUniformVectors = 1024;
        const scene = new Scene(engine);
        const material = new GaussianSplattingMaterial("splat", scene);
        const debug = new GaussianSplattingDebugMaterialPlugin(material);
        const scales = [1, 1.5625, 0];
        const mesh = { isCompound: true, getPartOpacityScale: (i: number) => scales[i] ?? 1 } as unknown as GaussianSplattingMesh;
        debug["_partCount"] = 3;
        debug.opacityCulling = { min: 0.25, max: 1 };

        const sync = (): boolean => debug["_syncPartOpacityRangeScales"](mesh, 3);
        expect(sync()).toBe(true);
        const data = debug.getResolvedPartData(3, engine, mesh);
        const maxParts = data.maxPartCount;
        const range = (part: number) => [data.data[(maxParts + part) * 4 + 2], data.data[(maxParts + part) * 4 + 3]];
        expect(range(0)).toEqual([0.25, 1]);
        expect(range(1)[0]).toBeCloseTo(0.25 / 1.5625, 6);
        expect(range(1)[1]).toBeCloseTo(1 / 1.5625, 6);
        // Zero scale: final opacity is always 0, which is outside [0.25, 1].
        expect(range(2)[0]).toBeGreaterThan(range(2)[1]);
        expect(debug.getResolvedPartData(3, engine, mesh)).toBe(data);

        scales[1] = 2;
        const updated = debug.getResolvedPartData(3, engine, mesh);
        expect(updated).not.toBe(data);
        expect(updated.data[(maxParts + 1) * 4 + 3]).toBeCloseTo(0.5, 6);

        debug.opacityCulling = { min: 0, max: 1 };
        scales[2] = 1;
        expect(debug.getResolvedPartData(3, engine, mesh).data[(maxParts + 2) * 4 + 2]).toBe(0);

        scene.dispose();
        engine.dispose();
    });

    it("keeps unfiltered parts unbounded and applies a standalone mesh opacity scale to point debug ranges", () => {
        const engine = new NullEngine();
        engine.getCaps().maxVertexUniformVectors = 1024;
        const scene = new Scene(engine);
        const material = new GaussianSplattingMaterial("splat", scene);
        const debug = new GaussianSplattingDebugMaterialPlugin(material);

        debug.setPartOptions(0, { opacityCulling: { min: 0.4, max: 0.6 } });
        const unfiltered = debug.getResolvedPartData(2, engine);
        const maxParts = unfiltered.maxPartCount;
        const range = (data: Float32Array, part: number) => [data[(maxParts + part) * 4 + 2], data[(maxParts + part) * 4 + 3]];
        expect(range(unfiltered.data, 1)).toEqual([-1e9, 1e9]);

        const standalone = { isCompound: false, opacityScale: 0.5 } as unknown as GaussianSplattingMesh;
        debug.opacityCulling = { min: 0.4, max: 0.6 };
        const scaled = debug.getResolvedPartData(1, engine, standalone);
        expect(range(scaled.data, 0)[0]).toBeCloseTo(0.8, 6);
        expect(range(scaled.data, 0)[1]).toBeCloseTo(1.2, 6);

        scene.dispose();
        engine.dispose();
    });

    it("keeps the jitter visit stride coprime to every supported upscale cycle", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);

        for (let n = 1; n <= 8; n++) {
            const total = n * n;
            const stride = controller["_coprimeStride"](total);
            expect(new Set(Array.from({ length: total }, (_, i) => (i * stride) % total)).size).toBe(total);
        }

        scene.dispose();
        engine.dispose();
    });

    it("packs the expected SH coefficients for degrees 1 through 4", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const textures = Array.from({ length: 5 }, (_, t) => Uint8Array.from({ length: 32 }, (_, i) => t * 32 + i));

        expect(controller["_packSh"](undefined, 0, 2)).toBeNull();
        for (const [degree, scalars] of [
            [1, 9],
            [2, 24],
            [3, 45],
            [4, 72],
        ]) {
            const packed = controller["_packSh"](textures, degree, 2)!;
            const bytes = new Uint8Array(packed.buffer);
            const stride = Math.ceil(scalars / 4) * 4;
            expect(bytes.length).toBe(stride * 2);
            for (let i = 0; i < 2; i++) {
                for (let k = 0; k < scalars; k++) {
                    expect(bytes[i * stride + k]).toBe(textures[Math.floor(k / 16)][i * 16 + (k % 16)]);
                }
            }
        }

        scene.dispose();
        engine.dispose();
    });

    it("keeps the decoded part count separate from the number of parts owning splats", () => {
        const engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        (engine.getCaps() as { maxTextureSize: number }).maxTextureSize = 16;
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingCompoundMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const data = new ArrayBuffer(32);
        const source = new GaussianSplattingMesh("source", null, scene);
        source.disableDepthSort = true;
        source.updateData(data);
        mesh.disableDepthSort = true;
        const second = new GaussianSplattingMesh("source2", null, scene);
        second.disableDepthSort = true;
        second.updateData(data);
        mesh.addParts([source, second]);
        mesh["_splatsData"] = data;
        controller["_decodedSplatsData"] = data;
        controller["_splatCount"] = 1;
        controller["_partCount"] = 1;
        controller["_decodedPartCount"] = 2;
        controller["_decodedRevision"] = mesh._splatDataRevision;
        controller["_decodedShDegree"] = mesh._shDegree;

        expect(mesh.partCount).toBe(2);
        expect(() => controller["_syncData"]()).not.toThrow();

        scene.dispose();
        engine.dispose();
    });

    it("bounds the view-space depth span by the parts and the camera interval", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const view = Matrix.Identity().m;
        controller["_partLocalMin"] = new Float32Array([-1, -1, -1]);
        controller["_partLocalMax"] = new Float32Array([1, 1, 1]);
        controller["_partScratch"].set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 2, 1]);

        expect(controller["_viewZSpan"](view, 0.5, 10)).toEqual([1, 3]);
        // Clamped to the camera interval, including when the camera is inside a part.
        controller["_partScratch"][14] = 0;
        expect(controller["_viewZSpan"](view, 0.5, 10)).toEqual([0.5, 1]);
        expect(controller["_viewZSpan"](view, 0.5, 10, false)).toEqual([-1, 1]);
        scene.useRightHandedSystem = true;
        controller["_partScratch"][14] = -2;
        expect(controller["_viewZSpan"](view, 0.5, 10)).toEqual([1, 3]);
        scene.useRightHandedSystem = false;

        // A single splat has no depth extent, so the span widens around it.
        controller["_partLocalMin"] = new Float32Array([0, 0, 0]);
        controller["_partLocalMax"] = new Float32Array([0, 0, 0]);
        controller["_partScratch"][14] = 10;
        const [spanMin, spanMax] = controller["_viewZSpan"](view, 0.1, 0);
        expect(spanMin).toBeLessThan(10);
        expect(spanMax).toBeGreaterThan(10);
        expect(spanMax - spanMin).toBeLessThan(1);

        // Nothing visible falls back to the camera interval.
        controller["_partLocalMin"] = new Float32Array([NaN, NaN, NaN]);
        expect(controller["_viewZSpan"](view, 0.1, 5)).toEqual([0.1, 5]);

        scene.dispose();
        engine.dispose();
    });

    it("decodes splats like the classic _makeSplat without a GPU", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        const upload = vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        controller["_renderer"] = renderer;

        // Local mean, color, opacity and a degenerate (zero-scale) covariance.
        const degenerate = new ArrayBuffer(32);
        new Float32Array(degenerate).set([1, 2, 3, 0, 0, 0]);
        new Uint8Array(degenerate).set([10, 20, 30, 255, 255, 128, 128, 128], 24);
        controller["_decode"](degenerate);
        const [means, cov, colors, sh, degree, count] = upload.mock.calls[0];
        expect(Array.from(means)).toEqual([1, 2, 3, 0]);
        expect(cov[3]).toBe(0x3f800000);
        expect(colors[0] >>> 0).toBe(0xff1e140a);
        expect(sh).toBeNull();
        expect(degree).toBe(0);
        expect(count).toBe(1);

        const scaled = new ArrayBuffer(32);
        new Float32Array(scaled).set([0, 0, 0, 0.75, 0.375, 0.1875]);
        // Rotation bytes decode as (b-127.5)/127.5, so 128 is the closest encodable value to identity.
        new Uint8Array(scaled).set([255, 255, 255, 255, 0, 128, 128, 128], 24);
        controller["_decode"](scaled);
        const scaledCov = upload.mock.calls[1][1];
        // `_makeSplat` doubles the scale, so the factor is (2*0.75)^2 = 2.25.
        expect(new Float32Array(new Uint32Array([scaledCov[3]]).buffer)[0]).toBeCloseTo(2.25, 3);
        // Normalized diagonal is scale-invariant: s00/factor = 1, s11/factor = 0.25, s22/factor = 0.0625.
        expect(FromHalfFloat(scaledCov[0] & 0xffff)).toBeCloseTo(1, 3);
        expect(FromHalfFloat(scaledCov[1] >>> 16)).toBeCloseTo(0.25, 3);
        expect(FromHalfFloat(scaledCov[2] >>> 16)).toBeCloseTo(0.0625, 3);

        controller["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });

    it("uses the classic atlas means for appended parts with mixed Y conventions", () => {
        const engine = new NullEngine();
        vi.spyOn(engine, "updateTextureData").mockImplementation(() => {});
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        (engine.getCaps() as { maxTextureSize: number }).maxTextureSize = 16;
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        mesh.disableDepthSort = true;
        const first = new ArrayBuffer(32);
        new Float32Array(first).set([1, 2, 3, 1, 1, 1]);
        new Uint8Array(first).fill(128, 24);
        mesh.updateData(first);
        const other = new GaussianSplattingMesh("other", null, scene);
        other.disableDepthSort = true;
        const second = new ArrayBuffer(32);
        new Float32Array(second).set([4, 5, 6, 1, 1, 1]);
        new Uint8Array(second).fill(128, 24);
        other.updateData(second);
        const proxy = mesh.addPart(other);
        const controller = CreateController(mesh);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        const upload = vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        controller["_renderer"] = renderer;
        controller["_syncData"]();
        const positions = mesh._getPointDecodeInputs().positions!;
        const means = upload.mock.lastCall![0];
        expect(Array.from(means.subarray(0, 3))).toEqual(Array.from(positions.subarray(0, 3)));
        const offset = proxy._splatsDataOffset * 4;
        expect(Array.from(means.subarray(offset, offset + 3))).toEqual([4, 5, 6]);
        expect(Array.from(controller["_partLocalMin"].subarray(3, 6))).toEqual([4, 5, 6]);
        controller["_renderer"] = null;
        mesh["_partProxies"] = mesh["_partProxies"].filter((part) => !!part);
        scene.dispose();
        engine.dispose();
    });

    it("filters point opacity by source and compound part ranges", () => {
        const engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        (engine.getCaps() as { maxTextureSize: number }).maxTextureSize = 16;
        const scene = new Scene(engine);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        const upload = vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        vi.spyOn(renderer, "resetAccumulation").mockImplementation(() => {});
        const syncAlphas = (controller: GaussianPointSplattingController) => {
            controller["_syncData"]();
            return Array.from(upload.mock.lastCall![2], (color) => color >>> 24);
        };

        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        mesh.disableDepthSort = true;
        const data = new ArrayBuffer(3 * 32);
        const bytes = new Uint8Array(data);
        for (let i = 0; i < 3; i++) {
            bytes[i * 32 + 27] = 255;
            bytes.fill(128, i * 32 + 28, i * 32 + 32);
        }
        mesh.updateData(data);
        controller["_renderer"] = renderer;
        mesh.setSplatIndexRanges([{ offset: 1, count: 1 }]);
        expect(syncAlphas(controller)).toEqual([0, 255, 0]);
        mesh.setSplatIndexRanges([
            { offset: 2, count: 1 },
            { offset: 0, count: 1 },
        ]);
        expect(syncAlphas(controller)).toEqual([255, 0, 255]);
        mesh.setSplatIndexRanges([]);
        expect(syncAlphas(controller)).toEqual([0, 0, 0]);
        mesh.setSplatIndexRanges(null);
        expect(syncAlphas(controller)).toEqual([255, 255, 255]);
        controller["_renderer"] = null;

        const compound = new GaussianSplattingCompoundMesh("compound", null, scene);
        const compoundController = CreateController(compound);
        compound.disableDepthSort = true;
        compound.addParts(
            ["first", "second"].map((name) => {
                const source = new GaussianSplattingMesh(name, null, scene);
                source.disableDepthSort = true;
                const sourceData = new ArrayBuffer(32);
                new Uint8Array(sourceData)[27] = 255;
                source.updateData(sourceData);
                return source;
            })
        );
        compoundController["_renderer"] = renderer;
        compound.setPartSplatRanges(1, []);
        expect(syncAlphas(compoundController)).toEqual([255, 0]);
        compound.setPartSplatRanges(1, null);
        expect(syncAlphas(compoundController)).toEqual([255, 255]);

        compoundController["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });

    it("decodes once for both modes, re-decodes on data changes, and releases compute after both modes are off", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        mesh.disableDepthSort = true;
        const data = new ArrayBuffer(32);
        const bytes = new Uint8Array(data);
        bytes[27] = 255;
        bytes.fill(128, 28, 32);
        mesh.updateData(data);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        vi.spyOn(renderer, "supportsWorkload").mockReturnValue(true);
        const upload = vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        const dispose = vi.spyOn(renderer, "dispose").mockImplementation(() => {});
        controller["_renderer"] = renderer;

        controller["_colorMode"] = true;
        controller["_ensureCompute"]();
        controller["_depthMode"] = true;
        controller["_ensureCompute"]();
        expect(upload).toHaveBeenCalledTimes(1);

        bytes[27] = 64;
        mesh.updateData(data);
        expect(mesh._splatsData).toBe(controller["_decodedSplatsData"]);
        controller["_syncData"]();
        expect(upload).toHaveBeenCalledTimes(2);
        expect(upload.mock.lastCall![2][0] >>> 24).toBe(64);
        mesh._shDegree = 1;
        controller["_syncData"]();
        expect(upload).toHaveBeenCalledTimes(3);

        controller["_colorMode"] = false;
        controller["_releaseComputeIfIdle"]();
        expect(dispose).not.toHaveBeenCalled();
        controller["_depthMode"] = false;
        controller["_releaseComputeIfIdle"]();
        expect(dispose).toHaveBeenCalledOnce();
        expect(controller["_renderer"]).toBeNull();
        expect(controller["_computeObserver"]).toBeNull();

        scene.dispose();
        engine.dispose();
    });

    it.each([false, true])("keeps the last complete point data during an async reload and refreshes it afterwards (progressive: %s)", async (progressive) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        let now = 0;
        const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 30));
        const previousProgressiveAmount = GaussianSplattingMeshBase.ProgressiveUpdateAmount;
        const engine = new NullEngine();
        vi.spyOn(engine, "updateTextureData").mockImplementation(() => {});
        (engine.getCaps() as { maxTextureSize: number }).maxTextureSize = 16;
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -3), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        mesh.disableDepthSort = true;
        const count = 17;
        const data = new ArrayBuffer(count * 32);
        const floats = new Float32Array(data);
        const bytes = new Uint8Array(data);
        for (let i = 0; i < count; i++) {
            floats.set([1, i + 1, 3, 0.1, 0.1, 0.1], i * 8);
            bytes.fill(128, i * 32 + 24, i * 32 + 32);
        }
        mesh.updateData(data, undefined, { flipY: false });
        const controller = CreateController(mesh);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        vi.spyOn(renderer, "supportsWorkload").mockReturnValue(true);
        const upload = vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        controller["_renderer"] = renderer;
        controller["_colorMode"] = true;
        controller["_runCompute"] = vi.fn(() => controller["_syncData"]());
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        engine.currentRenderPassId = camera.renderPassId;
        onTestFinished(() => {
            GaussianSplattingMeshBase.ProgressiveUpdateAmount = previousProgressiveAmount;
            controller["_renderer"] = null;
            scene.dispose();
            engine.dispose();
            clock.mockRestore();
            vi.useRealTimers();
        });

        mesh.render(mesh.subMeshes[0], true);
        expect(upload).toHaveBeenCalledOnce();
        for (let i = 0; i < count; i++) {
            floats[i * 8] = 2;
        }
        GaussianSplattingMeshBase.ProgressiveUpdateAmount = progressive ? 1 : undefined;
        const reload = mesh.updateDataAsync(data);
        await vi.advanceTimersToNextTimerAsync();
        expect(mesh._getPointDecodeInputs().positions![4 * (count - 1)]).toBe(0);
        mesh.render(mesh.subMeshes[0], true);
        // The unfinished atlas is not decoded, so the live splats remain the last complete set.
        expect(upload).toHaveBeenCalledOnce();
        expect(Array.from(upload.mock.lastCall![0].subarray(4 * (count - 1), 4 * (count - 1) + 3))).toEqual([1, count, 3]);
        expect(upload.mock.lastCall![2].every((color) => color >>> 24 === 128)).toBe(true);

        await vi.runAllTimersAsync();
        await reload;
        mesh.render(mesh.subMeshes[0], true);
        expect(upload).toHaveBeenCalledTimes(2);
        expect(Array.from(upload.mock.lastCall![0].subarray(4 * (count - 1), 4 * (count - 1) + 3))).toEqual([2, count, 3]);
        mesh.render(mesh.subMeshes[0], true);
        expect(upload).toHaveBeenCalledTimes(2);
    });

    it("reuploads unchanged data and discards stale GPU state after device restoration", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        mesh.disableDepthSort = true;
        mesh.updateData(new ArrayBuffer(32));
        const controller = CreateController(mesh);
        const oldRenderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        vi.spyOn(oldRenderer, "supportsWorkload").mockReturnValue(true);
        vi.spyOn(oldRenderer, "updateSplats").mockImplementation(() => {});
        const dispose = vi.spyOn(oldRenderer, "dispose").mockImplementation(() => {});
        controller["_renderer"] = oldRenderer;
        controller["_colorMode"] = true;
        controller["_ensureCompute"]();
        controller["_enableColorBlit"]();
        controller["_depthMode"] = true;
        controller["_enableDepthBlit"]();
        const oldBlit = controller["_blit"];
        const oldDepthBlit = controller["_depthBlit"];
        const source = controller["_decodedSplatsData"];
        const oldRequest = controller["_autoRequestId"];
        controller["_resultReady"] = true;
        controller["_progressReady"] = true;
        controller["_budgetReadPending"] = true;
        controller["_autoN"] = 8;
        const newRenderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        const upload = vi.spyOn(newRenderer, "updateSplats").mockImplementation(() => {});
        controller["_ensureCompute"] = vi.fn(() => {
            controller["_renderer"] = newRenderer;
            controller["_syncData"]();
        });

        engine.onContextRestoredObservable.notifyObservers(engine);
        expect(dispose).toHaveBeenCalledOnce();
        expect(controller["_renderer"]).toBe(newRenderer);
        expect(controller["_blit"]).not.toBe(oldBlit);
        expect(controller["_depthBlit"]).not.toBe(oldDepthBlit);
        expect(upload).toHaveBeenCalledOnce();
        expect(controller["_decodedSplatsData"]).toBe(source);
        expect(controller["_autoRequestId"]).toBeGreaterThan(oldRequest);
        expect(controller["_resultReady"]).toBe(false);
        expect(mesh.pointSplattingProgress).toBeNull();
        expect(controller["_budgetReadPending"]).toBe(false);
        expect(controller["_autoN"]).toBe(2);
        const observer = controller["_restoreObserver"]!;
        controller["_renderer"] = null;
        controller.dispose();
        await vi.waitFor(() => expect(engine.onContextRestoredObservable.observers).not.toContain(observer));
        scene.dispose();
        engine.dispose();
    });

    it("skips decoding for streamed parts and for workloads beyond the device limits", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        mesh.disableDepthSort = true;
        mesh.updateData(new ArrayBuffer(64));
        const controller = CreateController(mesh);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        const supports = vi.spyOn(renderer, "supportsWorkload").mockReturnValue(false);
        const upload = vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        controller["_renderer"] = renderer;
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

        // Streamed parts never reach the CPU data, so their reserved padding must not be decoded.
        mesh["_hasStreamingPart"] = true;
        controller["_ensureCompute"]();
        expect(supports).not.toHaveBeenCalled();
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        expect(controller["_computeActive"]).toBe(false);
        mesh["_hasStreamingPart"] = false;

        controller["_ensureCompute"]();
        expect(supports).toHaveBeenCalledWith(2, 0, expect.any(Number), expect.any(Number));
        expect(upload).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);

        supports.mockReturnValue(true);
        controller["_ensureCompute"]();
        expect(upload).toHaveBeenCalledTimes(1);

        warn.mockRestore();
        controller["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });

    it.each(["raw SOG", "standalone stream"] as const)("falls back in both passes for %s without CPU data", async (source) => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        const mesh = new GaussianSplattingMesh("gpu-only", null, scene);
        mesh["_useSog"] = source === "raw SOG";
        mesh._vertexCount = 4;
        const controller = CreateController(mesh);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        const depth = scene.enableDepthRenderer(camera);
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(false);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(false);
        expect(warn).toHaveBeenCalledOnce();
        expect(controller["_computeActive"]).toBe(false);

        warn.mockRestore();
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it("caps the auto upsample factor at eight and only marks a generation measured after its reset frame", async () => {
        const { controller, renderer } = CreateAutoScaleSetup(0);
        vi.spyOn(renderer, "readPointCountAsync").mockResolvedValue(1_000_000_000);
        await controller["_convergeAutoScaleAsync"](2, 0, true, 0);
        expect(controller["_autoN"]).toBe(8);
        expect(controller["_budgetReadPending"]).toBe(false);
        // Restart once for the corrected factor, then mark the new generation measured.
        expect(renderer.accumulationVersion).toBe(1);
        expect(controller["_autoMeasuredGeneration"]).toBe(1);

        // The reset frame may over-count, so it only steers N (which still restarts accumulation).
        const reset = CreateAutoScaleSetup(4);
        vi.spyOn(reset.renderer, "readPointCountAsync").mockResolvedValue(1_000_000_000);
        await reset.controller["_convergeAutoScaleAsync"](2, 4, false, 0);
        expect(reset.controller["_autoN"]).toBe(8);
        expect(reset.controller["_autoMeasuredGeneration"]).toBe(-1);
        expect(reset.renderer.accumulationVersion).toBe(5);
    });

    it("ignores auto-scale readbacks made stale by a restart, a render scale change or a renderer replacement", async () => {
        // Accumulation restarted while the readback was in flight: adopt the factor but do not mark it measured.
        const restarted = CreateAutoScaleSetup(4);
        let finishRestarted!: (value: number) => void;
        vi.spyOn(restarted.renderer, "readPointCountAsync").mockImplementation(() => new Promise<number>((resolve) => (finishRestarted = resolve)));
        const pending = restarted.controller["_convergeAutoScaleAsync"](2, 4, true, 0);
        restarted.renderer.resetAccumulation();
        finishRestarted(1_000_000_000);
        await pending;
        expect(restarted.controller["_autoMeasuredGeneration"]).toBe(-1);
        expect(restarted.controller["_autoN"]).toBe(8);
        expect(restarted.renderer.accumulationVersion).toBe(6);

        // The render scale changed: neither adopt the factor nor restart again.
        const rescaled = CreateAutoScaleSetup(0);
        let finishRescaled!: (value: number) => void;
        vi.spyOn(rescaled.renderer, "readPointCountAsync").mockImplementation(() => new Promise<number>((resolve) => (finishRescaled = resolve)));
        rescaled.controller["_updateAutoScale"](2, 0, true);
        rescaled.mesh.pointSplattingRenderScale = 0.5;
        rescaled.mesh.pointSplattingRenderScale = "auto";
        expect(rescaled.renderer.accumulationVersion).toBe(2);
        finishRescaled(1_000_000_000);
        await Promise.resolve();
        await Promise.resolve();
        expect(rescaled.controller["_autoN"]).toBe(2);
        expect(rescaled.renderer.accumulationVersion).toBe(2);
        expect(rescaled.controller["_budgetReadPending"]).toBe(false);

        // The renderer was released and replaced: only the new renderer's readback counts.
        const { controller, renderer: oldRenderer } = CreateAutoScaleSetup(0);
        let finishOld!: (value: number) => void;
        vi.spyOn(oldRenderer, "readPointCountAsync").mockImplementation(() => new Promise<number>((resolve) => (finishOld = resolve)));
        vi.spyOn(oldRenderer, "dispose").mockImplementation(() => {});
        controller["_updateAutoScale"](2, 0, true);
        controller["_colorMode"] = false;
        controller["_releaseComputeIfIdle"]();
        const newRenderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        newRenderer["_accumGeneration"] = 0;
        let finishNew!: (value: number) => void;
        vi.spyOn(newRenderer, "readPointCountAsync").mockImplementation(() => new Promise<number>((resolve) => (finishNew = resolve)));
        controller["_renderer"] = newRenderer;
        controller["_colorMode"] = true;
        controller["_updateAutoScale"](2, 0, true);
        finishOld(1_000_000_000);
        await Promise.resolve();
        expect(controller["_autoN"]).toBe(2);
        expect(controller["_budgetReadPending"]).toBe(true);
        finishNew(1_000_000_000);
        await Promise.resolve();
        expect(controller["_autoN"]).toBe(8);
        expect(controller["_budgetReadPending"]).toBe(false);
    });

    it("restarts accumulation only when a point setting actually changes", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        renderer["_accumGeneration"] = 7;
        renderer["_hasPrevVp"] = true;
        const reset = vi.spyOn(renderer, "resetAccumulation");
        controller["_renderer"] = renderer;
        controller["_autoMeasuredGeneration"] = 7;

        mesh.pointSplattingRenderScale = 0.5;
        expect(reset).toHaveBeenCalledTimes(1);
        expect(renderer.accumulationVersion).toBe(8);
        expect(controller["_autoMeasuredGeneration"]).toBe(-1);
        // Clearing the previous view-projection would make renderToBuffer reset again next frame.
        expect(renderer["_hasPrevVp"]).toBe(true);
        mesh.pointSplattingRenderScale = 0.5;
        expect(reset).toHaveBeenCalledTimes(1);

        expect(mesh.pointSplattingScale).toBe(1);
        mesh.pointSplattingScale = 2;
        expect(reset).toHaveBeenCalledTimes(2);
        mesh.pointSplattingScale = 2;
        expect(reset).toHaveBeenCalledTimes(2);

        expect(mesh.pointSplattingOcclusionCulling).toBe(false);
        mesh.pointSplattingOcclusionCulling = true;
        expect(renderer.occlusionCulling).toBe(true);
        expect(reset).toHaveBeenCalledTimes(3);
        mesh.pointSplattingOcclusionCulling = true;
        expect(reset).toHaveBeenCalledTimes(3);

        controller["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });

    it("uploads material alpha and the current world transform of each part", () => {
        const engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        (engine.getCaps() as { maxTextureSize: number }).maxTextureSize = 16;
        const scene = new Scene(engine);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        const setParts = vi.spyOn(renderer, "setPartData").mockImplementation(() => {});

        const mesh = new GaussianSplattingCompoundMesh("splat", null, scene);
        const controller = CreateController(mesh);
        mesh.disableDepthSort = true;
        const proxies = mesh.addParts(
            ["first", "second"].map((name) => {
                const source = new GaussianSplattingMesh(name, null, scene);
                source.disableDepthSort = true;
                const data = new ArrayBuffer(32);
                new Uint8Array(data)[27] = 255;
                source.updateData(data);
                return source;
            })
        );
        mesh.computeWorldMatrix(true);
        const material = new GaussianSplattingMaterial("material", scene);
        material.alpha = 0.5;
        mesh.material = material;
        controller["_renderer"] = renderer;
        controller["_syncData"]();
        proxies[1].position.x = 5;
        controller["_uploadParts"]();
        const parts = setParts.mock.lastCall![0];
        expect(parts[40 + 12]).toBe(5);
        expect(parts[16]).toBeCloseTo(0.5);
        expect(parts[40 + 16]).toBeCloseTo(0.5);
        controller["_renderer"] = null;

        // A non-compound mesh moved during the frame: getWorldMatrix() alone would return the cached matrix.
        const single = new GaussianSplattingMesh("single", null, scene);
        const singleController = CreateController(single);
        single.computeWorldMatrix(true);
        singleController["_renderer"] = renderer;
        singleController["_partCount"] = 1;
        single.getWorldMatrix();
        single.position.y = 3;
        singleController["_uploadParts"]();
        expect(setParts.mock.lastCall![0][13]).toBe(3);

        singleController["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });

    it("rebuilds the classic debug texture after the point path consumed a part scale change", () => {
        const engine = new NullEngine();
        engine.getCaps().maxVertexUniformVectors = 1024;
        const scene = new Scene(engine);
        const material = new GaussianSplattingMaterial("splat", scene);
        const debug = new GaussianSplattingDebugMaterialPlugin(material);
        const scales = [1, 1];
        const mesh = { isCompound: true, getPartOpacityScale: (i: number) => scales[i] ?? 1 } as unknown as GaussianSplattingMesh;
        debug["_partCount"] = 2;
        debug.opacityCulling = { min: 0.25, max: 1 };
        const rebuild = vi.spyOn(debug as unknown as { _updateOrCreateTexture: () => void }, "_updateOrCreateTexture");
        const subMesh = {
            effect: { setTexture: vi.fn() },
            getMesh: () => ({ material: { _sourceMesh: mesh } }),
        } as unknown as SubMesh;
        const bind = () => debug.bindForSubMesh(null as unknown as UniformBuffer, scene, engine, subMesh);

        bind();
        bind();
        expect(rebuild).toHaveBeenCalledTimes(1);

        // The point path consumes the change first; the next classic bind must still refresh the texture.
        scales[0] = 1.5625;
        debug.getResolvedPartData(2, engine, mesh);
        bind();
        expect(rebuild).toHaveBeenCalledTimes(2);
        bind();
        expect(rebuild).toHaveBeenCalledTimes(2);

        scene.dispose();
        engine.dispose();
    });

    it("converts debug opacity ranges with the current part scales when point data is uploaded", () => {
        const engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        (engine.getCaps() as { maxTextureSize: number }).maxTextureSize = 16;
        const scene = new Scene(engine);
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        const setParts = vi.spyOn(renderer, "setPartData").mockImplementation(() => {});

        const mesh = new GaussianSplattingCompoundMesh("splat", null, scene);
        const controller = CreateController(mesh);
        mesh.disableDepthSort = true;
        mesh.addParts(
            ["first", "second"].map((name) => {
                const source = new GaussianSplattingMesh(name, null, scene);
                source.disableDepthSort = true;
                source.updateData(new ArrayBuffer(32));
                return source;
            })
        );
        const material = new GaussianSplattingMaterial("material", scene);
        mesh.material = material;
        const debug = new GaussianSplattingDebugMaterialPlugin(material);
        debug.opacityCulling = { min: 0.25, max: 1 };
        controller["_renderer"] = renderer;
        controller["_syncData"]();

        // Part 0 is a SOG v3 part; the range is stored in raw units. Rows are 4 floats, row 1 holds min/max opacity in z/w.
        mesh["_partOpacityScales"][0] = 1.5625;
        mesh["_partOpacityScales"][1] = 1;
        controller["_uploadParts"]();
        let parts = setParts.mock.lastCall![0];
        expect(parts[24 + 2]).toBeCloseTo(0.25 / 1.5625, 6);
        expect(parts[24 + 3]).toBeCloseTo(1 / 1.5625, 6);
        expect(parts[40 + 24 + 2]).toBeCloseTo(0.25, 6);

        // The scale changes without any classic bind in between (e.g. part replaced/compacted while rendering points).
        mesh["_partOpacityScales"][0] = 1;
        controller["_uploadParts"]();
        parts = setParts.mock.lastCall![0];
        expect(parts[24 + 2]).toBeCloseTo(0.25, 6);
        expect(parts[24 + 3]).toBeCloseTo(1, 6);

        controller["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });

    it("falls back to the classic path for views the point path cannot reproduce", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        expect(controller["_hasUnsupportedView"]()).toBe(true);

        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        expect(controller["_hasUnsupportedView"]()).toBe(false);
        camera.projectionPlaneTilt = 0.1;
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        expect(controller["_hasUnsupportedView"]()).toBe(false);
        camera.projectionPlaneTilt = 0;
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        expect(controller["_hasUnsupportedView"]()).toBe(false);
        scene.clipPlane = new Plane(0, 1, 0, 0);
        expect(controller["_hasUnsupportedView"]()).toBe(true);
        scene.clipPlane = null;
        mesh.material!.clipPlane6 = new Plane(0, 1, 0, 0);
        expect(controller["_hasUnsupportedView"]()).toBe(true);
        mesh.material!.clipPlane6 = null;
        expect(controller["_hasUnsupportedView"]()).toBe(false);
        camera._rigCameras.push(new FreeCamera("eye", Vector3.Zero(), scene));
        expect(controller["_hasUnsupportedView"]()).toBe(true);

        scene.dispose();
        engine.dispose();
    });

    it.each(["engine", "scene"])("uses classic color and depth for %s-level floating origin", async (mode) => {
        const engine = new NullEngine();
        engine.getCreationOptions().useLargeWorldRendering = mode === "engine";
        const scene = new Scene(engine, { useFloatingOrigin: mode === "scene" });
        const camera = new FreeCamera("camera", new Vector3(0, 0, -3), scene);
        camera.setTarget(Vector3.Zero());
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_runCompute"] = vi.fn();
        expect(scene.floatingOriginMode).toBe(true);
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(false);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(false);
        expect(controller["_runCompute"]).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it("shares compatible passes and preserves color history across incompatible depth inputs", async () => {
        const engine = new NullEngine({ renderWidth: 400, renderHeight: 200 });
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        mesh.disableDepthSort = true;
        mesh.updateData(new ArrayBuffer(32));
        const controller = CreateController(mesh);
        const depthRenderer = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_renderScale"] = 1;
        controller["_enableColorBlit"]();
        controller["_enableDepthBlit"]();
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        // Queue writes are visible to every dispatch in the frame, so only each buffer's final contents matter.
        const partContents = new Map<object, Float32Array>();
        Object.assign(engine, {
            _storageBuffers: [],
            createStorageBuffer: () => ({}),
            updateStorageBuffer: (buffer: object, data: Float32Array) => partContents.set(buffer, data.slice()),
        });
        renderer["_engine"] = engine;
        renderer["_partBuffers"] = [];
        renderer["_partUseFrames"] = [];
        renderer["_preprocessCs"] = Object.create(ComputeShader.prototype) as ComputeShader;
        vi.spyOn(renderer["_preprocessCs"], "setStorageBuffer").mockImplementation(() => {});
        renderer["_partSlot"] = 0;
        renderer["_prevPartData"] = new Float32Array(0);
        renderer["_accumGeneration"] = 0;
        renderer.kernelSize = GaussianSplattingMaterial.KernelSize;
        renderer.minPixelSize = GaussianSplattingMaterial.MinPixelSize;
        renderer.compensation = GaussianSplattingMaterial.Compensation;
        vi.spyOn(renderer, "supportsWorkload").mockReturnValue(true);
        vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        controller["_renderer"] = renderer;
        const dispatchedParts: object[] = [];
        const compute = vi.fn(() => {
            controller["_syncData"]();
            controller["_uploadParts"]();
            dispatchedParts.push(renderer["_parts"]!.getBuffer());
            controller["_progressGeneration"] = renderer.accumulationVersion;
            controller["_vpMatrix"].copyFrom(scene.getTransformMatrix());
            const { width, height } = controller["_getOutputSize"]();
            controller["_computedWidth"] = width;
            controller["_computedHeight"] = height;
            controller["_resultReady"] = true;
        });
        controller["_runCompute"] = compute;
        controller["_ensureCompute"]();
        const colorMesh = controller["_blitMesh"]!;
        const depthMesh = controller["_depthBlitMesh"]!;
        vi.spyOn(controller["_blit"]!, "isReady").mockReturnValue(true);
        vi.spyOn(controller["_depthBlit"]!, "isReady").mockReturnValue(true);
        const colorDraw = vi.spyOn(colorMesh, "render").mockReturnValue(colorMesh);
        const depthDraw = vi.spyOn(depthMesh, "render").mockReturnValue(depthMesh);
        const originalClassic = GaussianSplattingMeshBase.prototype["_drawColorPass"];
        const classic = vi.fn<typeof originalClassic>().mockReturnValue(mesh);
        GaussianSplattingMeshBase.prototype["_drawColorPass"] = classic;
        onTestFinished(() => {
            GaussianSplattingMeshBase.prototype["_drawColorPass"] = originalClassic;
        });

        scene.onBeforeRenderObservable.notifyObservers(scene);
        expect(compute).not.toHaveBeenCalled();
        // A late callback updates the camera before the first compositor draws.
        camera.position.x = 1;
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
        mesh["_drawColorPass"](mesh, depthMesh.subMeshes[0], false);
        expect(compute).toHaveBeenCalledTimes(1);
        expect(controller["_vpMatrix"].equals(scene.getTransformMatrix())).toBe(true);
        expect(depthDraw).toHaveBeenCalledTimes(1);

        engine.currentRenderPassId = camera.renderPassId;
        mesh["_drawColorPass"](mesh, colorMesh.subMeshes[0], true);
        expect(compute).toHaveBeenCalledTimes(1);
        expect(colorDraw).toHaveBeenCalledTimes(1);

        // A different depth projection must not reset the retained color history.
        scene.setTransformMatrix(camera.getViewMatrix(), Matrix.PerspectiveFovLH(camera.fov, 1, camera.minZ, camera.maxZ));
        engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
        mesh["_drawColorPass"](mesh, depthMesh.subMeshes[0], false);
        expect(compute).toHaveBeenCalledTimes(1);
        expect(controller["_vpMatrix"].equals(scene.getTransformMatrix())).toBe(false);
        expect(depthDraw).toHaveBeenCalledTimes(1);
        expect(classic).toHaveBeenCalledTimes(1);

        camera.position.x = 2;
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        engine.currentRenderPassId = camera.renderPassId;
        mesh["_drawColorPass"](mesh, colorMesh.subMeshes[0], true);
        engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
        mesh["_drawColorPass"](mesh, depthMesh.subMeshes[0], false);
        expect(compute).toHaveBeenCalledTimes(2);
        expect(depthDraw).toHaveBeenCalledTimes(2);

        camera.outputRenderTarget = new RenderTargetTexture("resized", 200, scene);
        depthRenderer.getDepthMap().resize(200);
        engine.currentRenderPassId = camera.outputRenderTarget.renderPassId;
        mesh["_drawColorPass"](mesh, colorMesh.subMeshes[0], true);
        engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
        mesh["_drawColorPass"](mesh, depthMesh.subMeshes[0], false);
        expect(compute).toHaveBeenCalledTimes(3);
        expect(controller["_computedWidth"]).toBe(200);
        expect(controller["_computedHeight"]).toBe(200);

        scene.onBeforeRenderObservable.notifyObservers(scene);
        expect(compute).toHaveBeenCalledTimes(3);
        mesh["_drawColorPass"](mesh, depthMesh.subMeshes[0], false);
        expect(compute).toHaveBeenCalledTimes(4);
        expect(classic).toHaveBeenCalledTimes(1);

        let depthX = 1;
        let colorX = 2;
        const before = mesh.onBeforeRenderObservable.add(() => {
            mesh.position.x = engine.currentRenderPassId === depthRenderer.getDepthMap().renderPassId ? depthX : colorX;
        });
        engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
        mesh.render(mesh.subMeshes[0], false);
        expect(compute).toHaveBeenCalledTimes(4);
        expect(renderer["_prevPartData"][12]).toBe(0);
        expect(classic).toHaveBeenCalledTimes(2);
        engine.currentRenderPassId = camera.outputRenderTarget.renderPassId;
        mesh.render(mesh.subMeshes[0], true);
        expect(compute).toHaveBeenCalledTimes(5);
        expect(renderer["_prevPartData"][12]).toBe(2);
        mesh.render(mesh.subMeshes[0], true);
        expect(compute).toHaveBeenCalledTimes(5);
        expect(partContents.get(dispatchedParts[3])![12]).toBe(0);
        expect(partContents.get(dispatchedParts[4])![12]).toBe(2);

        // Next frame: depth reuses the unchanged parts while color changes them; the depth run must keep them.
        engine["_frameId"]++;
        scene.onBeforeRenderObservable.notifyObservers(scene);
        depthX = 2;
        colorX = 3;
        engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
        mesh.render(mesh.subMeshes[0], false);
        engine.currentRenderPassId = camera.outputRenderTarget.renderPassId;
        mesh.render(mesh.subMeshes[0], true);
        expect(compute).toHaveBeenCalledTimes(7);
        expect(partContents.get(dispatchedParts[5])![12]).toBe(2);
        expect(partContents.get(dispatchedParts[6])![12]).toBe(3);
        const generation = renderer.accumulationVersion;
        depthX = 0;
        for (let frame = 0; frame < 3; frame++) {
            engine["_frameId"]++;
            scene.onBeforeRenderObservable.notifyObservers(scene);
            engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
            mesh.render(mesh.subMeshes[0], false);
            expect(compute).toHaveBeenCalledTimes(7 + frame);
            expect(renderer.accumulationVersion).toBe(generation);
            engine.currentRenderPassId = camera.outputRenderTarget.renderPassId;
            mesh.render(mesh.subMeshes[0], true);
            expect(compute).toHaveBeenCalledTimes(8 + frame);
            expect(renderer.accumulationVersion).toBe(generation);
        }
        mesh.onBeforeRenderObservable.remove(before);
        engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
        mesh.visibility = 0.5;
        expect(controller.handlesCurrentPass).toBe(false);
        mesh.visibility = 1;
        mesh.material!.alpha = 0.5;
        expect(controller.handlesCurrentPass).toBe(false);
        mesh.material!.alpha = 1;
        const material = mesh.material as GaussianSplattingMaterial;
        const kernelSize = material.kernelSize;
        material.kernelSize += 1;
        expect(controller.handlesCurrentPass).toBe(false);
        material.kernelSize = kernelSize;
        expect(controller.handlesCurrentPass).toBe(true);
        mesh._shDegree = 1;
        expect(controller.handlesCurrentPass).toBe(false);
        expect(controller["_decodedShDegree"]).toBe(0);
        mesh._shDegree = 0;
        expect(controller.handlesCurrentPass).toBe(true);
        expect(renderer.accumulationVersion).toBe(generation);

        const computeCalls = compute.mock.calls.length;
        const classicCalls = classic.mock.calls.length;
        for (let frame = 0; frame < 3; frame++) {
            engine["_frameId"]++;
            scene.onBeforeRenderObservable.notifyObservers(scene);
            camera.position.x += 0.2;
            scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
            scene.onBeforeCameraRenderObservable.notifyObservers(camera);
            const projection = camera.getProjectionMatrix().clone();
            camera["_projectionMatrix"].copyFrom(Matrix.PerspectiveFovLH(camera.fov, 1, camera.minZ, camera.maxZ));
            engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
            expect(controller.handlesCurrentPass).toBe(true);
            camera["_projectionMatrix"].copyFrom(projection);
            mesh["_drawColorPass"](mesh, depthMesh.subMeshes[0], false);
            engine.currentRenderPassId = camera.outputRenderTarget.renderPassId;
            mesh["_drawColorPass"](mesh, colorMesh.subMeshes[0], true);
            expect(compute).toHaveBeenCalledTimes(computeCalls + frame + 1);
            expect(classic).toHaveBeenCalledTimes(classicCalls);
        }

        const customProjection = Matrix.PerspectiveFovLH(camera.fov, 1, camera.minZ, camera.maxZ);
        scene.setTransformMatrix(camera.getViewMatrix(), customProjection);
        mesh["_drawColorPass"](mesh, colorMesh.subMeshes[0], true);
        expect(controller["_colorUsesCameraTransform"]).toBe(false);
        engine.currentRenderPassId = depthRenderer.getDepthMap().renderPassId;
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        expect(controller.handlesCurrentPass).toBe(false);
        scene.setTransformMatrix(camera.getViewMatrix(), customProjection);
        expect(controller.handlesCurrentPass).toBe(true);
        controller["_colorMode"] = false;
        mesh._shDegree = 1;
        mesh.position.x = 0;
        expect(controller.handlesCurrentPass).toBe(true);

        await vi.waitFor(() => expect(depthRenderer["_shadersLoaded"]).toBe(true));
        controller["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });

    it("retains point depth alone but falls back for incompatible point color dimensions", async () => {
        const engine = new NullEngine({ renderWidth: 128, renderHeight: 128 });
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        const postProcess = new PassPostProcess("half", 0.5, camera);
        postProcess.width = 64;
        postProcess.height = 64;
        controller["_colorMode"] = false;
        controller["_depthMode"] = true;
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        const compute = vi.fn(() => {
            const { width, height } = controller["_getOutputSize"]();
            controller["_computedWidth"] = width;
            controller["_computedHeight"] = height;
            controller["_vpMatrix"].copyFrom(scene.getTransformMatrix());
            controller["_resultReady"] = true;
        });
        controller["_runCompute"] = compute;
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(true);
        expect(controller["_computedWidth"]).toBe(128);
        expect(controller["_computedHeight"]).toBe(128);
        controller["_colorMode"] = true;
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(true);
        expect(controller["_computedWidth"]).toBe(64);
        expect(compute).toHaveBeenCalledTimes(2);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(false);
        expect(compute).toHaveBeenCalledTimes(2);
        postProcess.width = 128;
        postProcess.height = 128;
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(true);
        expect(compute).toHaveBeenCalledTimes(3);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(true);
        expect(compute).toHaveBeenCalledTimes(3);
        depth.getDepthMap().resize({ width: 96, height: 80 });
        expect(controller.drawColorPass(false)).toBe(false);
        expect(compute).toHaveBeenCalledTimes(3);
        controller["_colorMode"] = false;
        expect(controller.drawColorPass(false)).toBe(true);
        expect(controller["_computedWidth"]).toBe(96);
        expect(controller["_computedHeight"]).toBe(80);
        expect(compute).toHaveBeenCalledTimes(4);
        controller["_colorMode"] = true;
        mesh.material!.alphaMode = Constants.ALPHA_ADD;
        expect(controller.drawColorPass(false)).toBe(true);
        mesh.material!.alphaMode = Constants.ALPHA_COMBINE;
        expect(controller.drawColorPass(false)).toBe(false);
        postProcess.width = 96;
        expect(controller.drawColorPass(false)).toBe(false);
        postProcess.height = 80;
        expect(controller.drawColorPass(false)).toBe(true);
        scene.postProcessesEnabled = false;
        expect(controller.drawColorPass(false)).toBe(false);
        depth.getDepthMap().resize(128);
        expect(controller.drawColorPass(false)).toBe(true);
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it("waits for compute and compositor readiness without inserting classic passes", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_enableColorBlit"]();
        controller["_enableDepthBlit"]();
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        const compute = vi.fn(() => {});
        controller["_runCompute"] = compute;
        const colorMesh = controller["_blitMesh"]!;
        const depthMesh = controller["_depthBlitMesh"]!;
        const colorReady = vi.spyOn(controller["_blit"]!, "isReady").mockReturnValue(false);
        const depthReady = vi.spyOn(controller["_depthBlit"]!, "isReady").mockReturnValue(false);
        const colorDraw = vi.spyOn(colorMesh, "render").mockReturnValue(colorMesh);
        const depthDraw = vi.spyOn(depthMesh, "render").mockReturnValue(depthMesh);
        const originalClassic = GaussianSplattingMeshBase.prototype["_drawColorPass"];
        const classic = vi.fn<typeof originalClassic>().mockReturnValue(mesh);
        GaussianSplattingMeshBase.prototype["_drawColorPass"] = classic;
        onTestFinished(() => {
            GaussianSplattingMeshBase.prototype["_drawColorPass"] = originalClassic;
        });

        engine.currentRenderPassId = camera.renderPassId;
        mesh["_drawColorPass"](mesh, colorMesh.subMeshes[0], true);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        mesh["_drawColorPass"](mesh, depthMesh.subMeshes[0], false);
        expect(compute).toHaveBeenCalledTimes(2);
        expect(colorDraw).not.toHaveBeenCalled();
        expect(depthDraw).not.toHaveBeenCalled();

        controller["_vpMatrix"].copyFrom(scene.getTransformMatrix());
        controller["_computedWidth"] = engine.getRenderWidth();
        controller["_computedHeight"] = engine.getRenderHeight();
        controller["_resultReady"] = true;
        engine.currentRenderPassId = camera.renderPassId;
        mesh["_drawColorPass"](mesh, colorMesh.subMeshes[0], true);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        mesh["_drawColorPass"](mesh, depthMesh.subMeshes[0], false);
        expect(compute).toHaveBeenCalledTimes(2);
        expect(colorReady).toHaveBeenCalled();
        expect(depthReady).toHaveBeenCalled();
        expect(colorDraw).not.toHaveBeenCalled();
        expect(depthDraw).not.toHaveBeenCalled();
        expect(classic).not.toHaveBeenCalled();

        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it.each([Constants.ALPHA_ADD, Constants.ALPHA_MULTIPLY, Constants.ALPHA_PREMULTIPLIED])(
        "falls back for unsupported source blending (%s) without disabling point depth",
        async (alphaMode) => {
            const engine = new NullEngine();
            const scene = new Scene(engine);
            const camera = new FreeCamera("camera", Vector3.Zero(), scene);
            const mesh = new GaussianSplattingMesh("splat", null, scene);
            const controller = CreateController(mesh);
            const depth = scene.enableDepthRenderer(camera);
            controller["_colorMode"] = true;
            controller["_depthMode"] = true;
            controller["_runCompute"] = vi.fn();
            engine.currentRenderPassId = camera.renderPassId;
            mesh.material!.alphaMode = alphaMode;
            expect(controller.drawColorPass(true)).toBe(false);
            engine.currentRenderPassId = depth.getDepthMap().renderPassId;
            expect(controller.drawColorPass(false)).toBe(true);
            engine.currentRenderPassId = camera.renderPassId;
            mesh.material!.alphaMode = Constants.ALPHA_COMBINE;
            expect(controller.drawColorPass(true)).toBe(true);
            mesh.material!.alphaMode = alphaMode;
            expect(controller.drawColorPass(true)).toBe(false);
            await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
            scene.dispose();
            engine.dispose();
        }
    );

    it.each([Material.MATERIAL_OPAQUE, Material.MATERIAL_ALPHATEST, Material.MATERIAL_ALPHATESTANDBLEND])(
        "falls back for incompatible transparency mode (%s) and reevaluates changes without disabling point depth",
        async (transparencyMode) => {
            const engine = new NullEngine();
            const scene = new Scene(engine);
            const camera = new FreeCamera("camera", Vector3.Zero(), scene);
            const mesh = new GaussianSplattingMesh("splat", null, scene);
            const material = mesh.material!;
            const controller = CreateController(mesh);
            const depth = scene.enableDepthRenderer(camera);
            controller["_colorMode"] = true;
            controller["_depthMode"] = true;
            controller["_runCompute"] = vi.fn();
            material.alpha = 0.5;
            mesh.visibility = 0.5;
            material.transparencyMode = transparencyMode;
            engine.currentRenderPassId = camera.renderPassId;
            expect(material.alphaMode).toBe(Constants.ALPHA_COMBINE);
            expect(controller.drawColorPass(true)).toBe(false);
            engine.currentRenderPassId = depth.getDepthMap().renderPassId;
            expect(controller.drawColorPass(false)).toBe(true);
            engine.currentRenderPassId = camera.renderPassId;
            material.transparencyMode = null;
            expect(controller.drawColorPass(true)).toBe(true);
            material.transparencyMode = transparencyMode;
            expect(controller.drawColorPass(true)).toBe(false);
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            expect(controller.drawColorPass(true)).toBe(true);
            material.transparencyMode = transparencyMode;
            expect(controller.drawColorPass(true)).toBe(false);
            await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
            scene.dispose();
            engine.dispose();
        }
    );

    it("reevaluates source material compatibility without disabling point depth", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const source = mesh.material!;
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_runCompute"] = vi.fn();
        class CustomGaussianMaterial extends GaussianSplattingMaterial {}
        const incompatible = [new NodeMaterial("graph", scene), new StandardMaterial("custom", scene), new CustomGaussianMaterial("subclass", scene)];
        for (const material of incompatible) {
            material.alphaMode = Constants.ALPHA_COMBINE;
            engine.currentRenderPassId = camera.renderPassId;
            expect(controller.drawColorPass(true)).toBe(true);
            mesh.material = material;
            expect(controller.drawColorPass(true)).toBe(false);
            engine.currentRenderPassId = depth.getDepthMap().renderPassId;
            expect(controller.drawColorPass(false)).toBe(true);
            mesh.material = source;
            engine.currentRenderPassId = camera.renderPassId;
            expect(controller.drawColorPass(true)).toBe(true);
        }
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it.each(["custom", "spoofed debug name", "debug subclass", "picking"])("reevaluates late %s plugins without disabling point depth", async (kind) => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const source = mesh.material as GaussianSplattingMaterial;
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_runCompute"] = vi.fn();
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(true);
        if (kind === "debug subclass") {
            class CustomDebugPlugin extends GaussianSplattingDebugMaterialPlugin {}
            new CustomDebugPlugin(source);
        } else if (kind === "picking") {
            new GaussianSplattingGpuPickingMaterialPlugin(source);
        } else {
            new MaterialPluginBase(source, kind === "spoofed debug name" ? "GaussianSplattingDebug" : "CustomColor", 200);
        }
        expect(source.constructor).toBe(GaussianSplattingMaterial);
        expect(controller.drawColorPass(true)).toBe(false);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(true);
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it.each(["debug", "solid color", "projected size", "overdraw"])("supports only reproducible or disabled neutral %s plugin behavior", async (kind) => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const source = mesh.material as GaussianSplattingMaterial;
        const plugin =
            kind === "debug"
                ? new GaussianSplattingDebugMaterialPlugin(source)
                : kind === "solid color"
                  ? new GaussianSplattingSolidColorMaterialPlugin(source)
                  : kind === "projected size"
                    ? new GaussianSplattingSizeMaterialPlugin(source)
                    : new GaussianSplattingOverdrawMaterialPlugin(source);
        const setEnabled = (enabled: boolean) => {
            if (plugin instanceof GaussianSplattingDebugMaterialPlugin) {
                plugin.opacityScale = enabled ? 0.5 : 1;
            } else {
                plugin.isEnabled = enabled;
            }
        };
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_runCompute"] = vi.fn();
        engine.currentRenderPassId = camera.renderPassId;
        setEnabled(false);
        expect(controller.drawColorPass(true)).toBe(true);
        setEnabled(true);
        expect(controller.drawColorPass(true)).toBe(kind === "debug");
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(true);
        setEnabled(false);
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(true);
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it.each(["material wireframe", "material points", "scene wireframe", "scene points", "mesh override"])("reevaluates %s fill modes each draw", async (kind) => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const material = mesh.material!;
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_runCompute"] = vi.fn();
        const setEnabled = (enabled: boolean) => {
            if (kind === "material wireframe") {
                material.wireframe = enabled;
            } else if (kind === "material points") {
                material.pointsCloud = enabled;
            } else if (kind === "scene wireframe") {
                scene.forceWireframe = enabled;
            } else if (kind === "scene points") {
                scene.forcePointsCloud = enabled;
            } else {
                mesh.overrideRenderingFillMode = enabled ? Material.WireFrameFillMode : null;
            }
        };
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(true);
        setEnabled(true);
        expect(controller.drawColorPass(true)).toBe(false);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(!kind.startsWith("scene"));
        setEnabled(false);
        expect(controller.drawColorPass(false)).toBe(true);
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(true);
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it("falls back for partial viewports while retaining full-viewport point depth", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_runCompute"] = vi.fn();
        camera.viewport.width = 0.5;
        camera.viewport.height = 0.5;
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(false);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(true);
        depth.getDepthMap().ignoreCameraViewport = false;
        expect(controller.drawColorPass(false)).toBe(false);
        depth.getDepthMap().ignoreCameraViewport = true;
        expect(controller.drawColorPass(false)).toBe(true);
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(false);
        camera.viewport.width = 1;
        camera.viewport.height = 1;
        expect(controller.drawColorPass(true)).toBe(true);
        camera.viewport.x = 0.25;
        expect(controller.drawColorPass(true)).toBe(false);
        camera.viewport.x = 0;
        camera.viewport.y = 0.25;
        expect(controller.drawColorPass(true)).toBe(false);
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it("preserves applicable fog in classic color while keeping point depth", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_runCompute"] = vi.fn();
        engine.currentRenderPassId = camera.renderPassId;
        scene.fogMode = Scene.FOGMODE_EXP;
        expect(controller.drawColorPass(true)).toBe(false);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(true);
        engine.currentRenderPassId = camera.renderPassId;
        scene.fogEnabled = false;
        expect(controller.drawColorPass(true)).toBe(true);
        scene.fogEnabled = true;
        mesh.applyFog = false;
        expect(controller.drawColorPass(true)).toBe(true);
        mesh.applyFog = true;
        mesh.material!.fogEnabled = false;
        expect(controller.drawColorPass(true)).toBe(true);
        mesh.material!.fogEnabled = true;
        scene.fogMode = Scene.FOGMODE_NONE;
        expect(controller.drawColorPass(true)).toBe(true);
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it("preserves projected-size visualization and dynamically restores point color without disabling point depth", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const plugin = new GaussianSplattingSizeMaterialPlugin(mesh.material as GaussianSplattingMaterial);
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_runCompute"] = vi.fn();
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(false);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(true);
        engine.currentRenderPassId = camera.renderPassId;
        plugin.isEnabled = false;
        expect(controller.drawColorPass(true)).toBe(true);
        plugin.isEnabled = true;
        expect(controller.drawColorPass(true)).toBe(false);
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(true);
        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it("preserves an enabled solid-color override without disabling point depth", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const plugin = new GaussianSplattingSolidColorMaterialPlugin(mesh.material as GaussianSplattingMaterial, [Color3.Red()]);
        const controller = CreateController(mesh);
        const depth = scene.enableDepthRenderer(camera);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_resultReady"] = true;
        controller["_enableColorBlit"]();
        controller["_enableDepthBlit"]();
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        controller["_vpMatrix"].copyFrom(scene.getTransformMatrix());
        controller["_computedWidth"] = engine.getRenderWidth();
        controller["_computedHeight"] = engine.getRenderHeight();
        const colorMesh = controller["_blitMesh"]!;
        const depthMesh = controller["_depthBlitMesh"]!;
        vi.spyOn(controller["_blit"]!, "isReady").mockReturnValue(true);
        vi.spyOn(controller["_depthBlit"]!, "isReady").mockReturnValue(true);
        const colorDraw = vi.spyOn(colorMesh, "render").mockReturnValue(colorMesh);
        const depthDraw = vi.spyOn(depthMesh, "render").mockReturnValue(depthMesh);

        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(false);
        expect(colorDraw).not.toHaveBeenCalled();
        engine.currentRenderPassId = depth.getDepthMap().renderPassId;
        expect(controller.drawColorPass(false)).toBe(true);
        expect(depthDraw).toHaveBeenCalledTimes(1);
        plugin.isEnabled = false;
        engine.currentRenderPassId = camera.renderPassId;
        expect(controller.drawColorPass(true)).toBe(true);
        expect(colorDraw).toHaveBeenCalledTimes(1);

        await vi.waitFor(() => expect(depth["_shadersLoaded"]).toBe(true));
        scene.dispose();
        engine.dispose();
    });

    it("passes camera, projection and material state to the compute and compositors", async () => {
        const engine = new NullEngine();
        engine.getCaps().fragmentDepthSupported = true;
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        camera.maxZ = 1000;
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        mesh.disableDepthSort = true;
        const data = new ArrayBuffer(32);
        new Float32Array(data)[2] = 20;
        mesh.updateData(data);
        const controller = CreateController(mesh);
        controller["_colorMode"] = true;
        controller["_depthMode"] = true;
        controller["_renderScale"] = 1;
        controller["_enableColorBlit"]();
        controller["_enableDepthBlit"]();
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        vi.spyOn(renderer, "supportsWorkload").mockReturnValue(true);
        vi.spyOn(renderer, "updateSplats").mockImplementation(() => {});
        vi.spyOn(renderer, "resetAccumulation").mockImplementation(() => {});
        vi.spyOn(renderer, "setPartData").mockImplementation(() => {});
        const setProjection = vi.spyOn(renderer, "setProjectionMatrix").mockImplementation(() => {});
        const setCamera = vi.spyOn(renderer, "setCamera").mockImplementation(() => {});
        const renderToBuffer = vi.spyOn(renderer, "renderToBuffer").mockReturnValue(true);
        vi.spyOn(renderer, "renderedFrameCount", "get").mockReturnValue(0);
        vi.spyOn(renderer, "accumulationVersion", "get").mockReturnValue(0);
        vi.spyOn(renderer, "pixelCycleLength", "get").mockReturnValue(1);
        vi.spyOn(renderer, "outputWidth", "get").mockReturnValue(4);
        vi.spyOn(renderer, "outputHeight", "get").mockReturnValue(4);
        vi.spyOn(renderer, "accumBuffer", "get").mockReturnValue({} as never);
        vi.spyOn(renderer, "accumDepthBuffer", "get").mockReturnValue({} as never);
        controller["_renderer"] = renderer;
        const blit = controller["_blit"]!;
        vi.spyOn(blit, "setAccumBuffer").mockImplementation(() => {});
        vi.spyOn(blit, "setAccumDepthBuffer").mockImplementation(() => {});
        const setInverseProjection = vi.spyOn(blit, "setInverseProjection");
        const depthBlit = controller["_depthBlit"]!;
        vi.spyOn(depthBlit, "setAccumBuffer").mockImplementation(() => {});
        vi.spyOn(depthBlit, "setAccumDepthBuffer").mockImplementation(() => {});
        const setDepthInverseProjection = vi.spyOn(depthBlit, "setInverseProjection");
        const setLogDepth = vi.spyOn(blit, "setLogarithmicDepthConstant");
        controller["_ensureCompute"]();

        await vi.waitFor(() => {
            controller["_runCompute"]();
            expect(renderToBuffer).toHaveBeenCalled();
        });
        expect(setLogDepth).toHaveBeenLastCalledWith(0);

        (mesh.material as GaussianSplattingMaterial).useLogarithmicDepth = true;
        controller["_runCompute"]();
        expect(setLogDepth).toHaveBeenLastCalledWith(2 / Math.log2(1001));
        const projection = camera.getProjectionMatrix();
        expect(setProjection.mock.lastCall![0]).toBe(projection);
        expect(setInverseProjection.mock.lastCall![0].equals(Matrix.Invert(projection))).toBe(true);

        // Matches the classic material: a zero kernel size falls back to the default.
        (mesh.material as GaussianSplattingMaterial).kernelSize = 0;
        controller["_runCompute"]();
        expect(renderer.kernelSize).toBe(GaussianSplattingMaterial.KernelSize);

        const customProjection = Matrix.PerspectiveFovLH(camera.fov, 3, camera.minZ, camera.maxZ);
        customProjection.setRowFromFloats(0, customProjection.m[0], customProjection.m[1], 0.03, 0.02);
        customProjection.setRowFromFloats(1, customProjection.m[4], customProjection.m[5], -0.04, 0.1);
        scene.setTransformMatrix(camera.getViewMatrix(), customProjection);
        controller["_runCompute"]();
        expect(setCamera.mock.lastCall![0]).toBe(scene.getViewMatrix());
        expect(setCamera.mock.lastCall![1].equals(scene.getTransformMatrix())).toBe(true);
        expect(setProjection.mock.lastCall![0]).toBe(customProjection);
        expect(setInverseProjection.mock.lastCall![0].equals(Matrix.Invert(customProjection))).toBe(true);
        expect(setDepthInverseProjection.mock.lastCall![0].equals(Matrix.Invert(customProjection))).toBe(true);
        expect(setCamera.mock.lastCall![4]).toBeCloseTo((engine.getRenderWidth() * customProjection.m[0]) / 2);

        camera.minZ = 1;
        camera.maxZ = 5;
        camera.freezeProjectionMatrix(Matrix.PerspectiveFovLH(camera.fov, 1, 0.1, 50));
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
        controller["_runCompute"]();
        expect(setCamera.mock.lastCall![2]).toBeCloseTo(0.1);
        expect(setCamera.mock.lastCall![3]).toBeCloseTo(50, 2);
        expect(setCamera.mock.lastCall![10]).toBeGreaterThan(5);
        camera.unfreezeProjectionMatrix();

        // An ignored camera maxZ is an infinite far plane, so a splat beyond maxZ stays in the depth span.
        camera.maxZ = 5;
        camera.ignoreCameraMaxZ = true;
        scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix(true));
        controller["_runCompute"]();
        const [, , , far, , , , , , , vzMax] = setCamera.mock.lastCall!;
        expect(far).toBe(0);
        expect(vzMax).toBeGreaterThan(5);

        controller["_renderer"] = null;
        scene.dispose();
        engine.dispose();
    });

    it.each([
        { rightHanded: false, reverse: false, halfZ: false },
        { rightHanded: true, reverse: false, halfZ: false },
        { rightHanded: false, reverse: false, halfZ: true },
        { rightHanded: true, reverse: false, halfZ: true },
        { rightHanded: false, reverse: true, halfZ: true },
        { rightHanded: true, reverse: true, halfZ: true },
    ])("reads projection clipping planes with $rightHanded handedness, reverse=$reverse, halfZ=$halfZ", ({ rightHanded, reverse, halfZ }) => {
        const engine = new NullEngine();
        engine.isNDCHalfZRange = halfZ;
        engine.useReverseDepthBuffer = reverse;
        const scene = new Scene(engine);
        scene.useRightHandedSystem = rightHanded;
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        const projection = Matrix.Identity();
        if (rightHanded) {
            Matrix.PerspectiveFovRHToRef(1, 1, reverse ? 20 : 0.1, reverse ? 0.1 : 20, projection, true, halfZ, 0, reverse);
        } else {
            Matrix.PerspectiveFovLHToRef(1, 1, reverse ? 20 : 0.1, reverse ? 0.1 : 20, projection, true, halfZ, 0, reverse);
        }
        const interval = controller["_getProjectionClipRange"](projection)!;
        expect(interval[0]).toBeCloseTo(0.1);
        expect(interval[1]).toBeCloseTo(20, 2);
        if (rightHanded) {
            Matrix.PerspectiveFovRHToRef(1, 1, reverse ? 0 : 0.1, reverse ? 0.1 : 0, projection, true, halfZ, 0, reverse);
        } else {
            Matrix.PerspectiveFovLHToRef(1, 1, reverse ? 0 : 0.1, reverse ? 0.1 : 0, projection, true, halfZ, 0, reverse);
        }
        expect(controller["_getProjectionClipRange"](projection)![0]).toBeCloseTo(0.1);
        expect(controller["_getProjectionClipRange"](projection)![1]).toBe(0);
        if (rightHanded) {
            Matrix.OrthoOffCenterRHToRef(-1, 1, -1, 1, reverse ? 30 : 0.2, reverse ? 0.2 : 30, projection, halfZ);
        } else {
            Matrix.OrthoOffCenterLHToRef(-1, 1, -1, 1, reverse ? 30 : 0.2, reverse ? 0.2 : 30, projection, halfZ);
        }
        expect(controller["_getProjectionClipRange"](projection)![0]).toBeCloseTo(0.2);
        expect(controller["_getProjectionClipRange"](projection)![1]).toBeCloseTo(30, 2);
        scene.dispose();
        engine.dispose();
    });

    it.each([
        { rightHanded: false, reverse: false, custom: false },
        { rightHanded: true, reverse: false, custom: false },
        { rightHanded: false, reverse: true, custom: false },
        { rightHanded: true, reverse: true, custom: false },
        { rightHanded: false, reverse: false, custom: true },
        { rightHanded: true, reverse: false, custom: true },
        { rightHanded: false, reverse: true, custom: true },
        { rightHanded: true, reverse: true, custom: true },
    ])("bounds projected depth with handedness=$rightHanded, reverse=$reverse, custom=$custom", ({ rightHanded, reverse, custom }) => {
        const projection = Matrix.Identity();
        const near = reverse ? 20 : 0.1;
        const far = reverse ? 0.1 : 20;
        if (rightHanded) {
            Matrix.PerspectiveFovRHToRef(1, 1.5, near, far, projection, true, true, 0.2, reverse);
        } else {
            Matrix.PerspectiveFovLHToRef(1, 1.5, near, far, projection, true, true, 0.2, reverse);
        }
        if (custom) {
            projection.setRowFromFloats(0, projection.m[0], projection.m[1], 0.07, 0.03);
            projection.setRowFromFloats(1, projection.m[4], projection.m[5], -0.04, projection.m[7] - 0.05);
        }
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        renderer["_projZ"] = new Float32Array(4);
        Object.defineProperty(renderer, "_projectedDepthSpan", { value: new Float32Array([0, 1]) });
        renderer.rightHandedSystem = rightHanded;
        renderer.setCamera(Matrix.Identity(), projection, 0.1, 20, 1, 1, 0, 0, 0, 2, 6);
        renderer.setProjectionMatrix(projection, Matrix.Invert(projection), reverse);
        expect(renderer["_projectedDepth"]).toBe(true);
        const [min, max] = renderer["_getProjectedDepthSpan"]();
        for (const z of [2, 4, 6]) {
            for (const y of [-0.5, 0, 0.5]) {
                const ndc = Vector3.TransformCoordinates(new Vector3(0.3, y, rightHanded ? -z : z), projection);
                const depth = Math.max(0, Math.min(1, reverse ? 1 - ndc.z : ndc.z));
                expect(depth).toBeGreaterThanOrEqual(min - 1e-6);
                expect(depth).toBeLessThanOrEqual(max + 1e-6);
            }
        }
        renderer.setProjectionZ(1, 1, -0.1, 0);
        expect(renderer["_projectedDepth"]).toBe(false);
        expect(renderer["_projection"]).toBeNull();
    });

    it("bounds projected depth for padded jitter samples and when a projected horizon crosses the model", () => {
        const createRenderer = (projection: Matrix, vzMin: number, vzMax: number) => {
            const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
            renderer["_projZ"] = new Float32Array(4);
            Object.defineProperty(renderer, "_projectedDepthSpan", { value: new Float32Array(2) });
            renderer.setCamera(Matrix.Identity(), projection, 0.1, 20, 1, 1, 0, 0, 0, vzMin, vzMax);
            renderer.setProjectionMatrix(projection, Matrix.Invert(projection));
            return renderer;
        };

        // Non-divisible output sizes pad the last jitter samples past the NDC edge.
        const perspective = Matrix.Identity();
        Matrix.PerspectiveFovLHToRef(1, 1.5, 0.1, 20, perspective, true, true, 0.2);
        const padded = createRenderer(perspective, 2, 6);
        const maxY = (2 * Math.ceil(239 / 4) * 4) / 239 - 1;
        const y = (maxY * 2) / (perspective.m[5] - maxY * perspective.m[7]);
        const depth = Vector3.TransformCoordinates(new Vector3(0, y, 2), perspective).z;
        expect(depth).toBeGreaterThanOrEqual(padded["_getProjectedDepthSpan"](1, maxY)[0] - 1e-6);

        const horizon = Matrix.Identity();
        horizon.setRowFromFloats(0, 1, 0, 0.1, 0);
        horizon.setRowFromFloats(2, 0, 0, 1, -1);
        const crossing = createRenderer(horizon, 0.5, 2);
        expect(crossing["_projectedDepth"]).toBe(true);
        const span = crossing["_getProjectedDepthSpan"]();
        expect(Array.from(span)).toEqual([0, 1]);
        expect(crossing["_getProjectedDepthSpan"]()).toBe(span);
    });

    it("rejects workloads that exceed the device storage buffer limits", () => {
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        Object.defineProperty(renderer, "_engine", { value: { currentLimits: { maxStorageBufferBindingSize: 134217728, maxBufferSize: 268435456 } } });

        expect(renderer.supportsWorkload(1_000_000, 0, 1920, 1080)).toBe(true);
        // 64 bytes of screen data per Gaussian.
        expect(renderer.supportsWorkload(3_000_000, 0, 1920, 1080)).toBe(false);
        // 16 bytes of accumulated color per output pixel.
        expect(renderer.supportsWorkload(1_000_000, 0, 5120, 2880)).toBe(false);
        // Degree-4 SH packs 72 bytes per Gaussian, more than the screen data.
        expect(renderer.supportsWorkload(2_000_000, 3, 1920, 1080)).toBe(true);
        expect(renderer.supportsWorkload(2_000_000, 4, 1920, 1080)).toBe(false);
    });

    it("keeps disabled Hi-Z allocation minimal and safely rebuilds it on toggles and resize", () => {
        const engine = new NullEngine();
        const create = vi.fn((size: number) => ({ capacity: size }));
        const release = vi.fn(() => true);
        const uploads = new Map<object, number>();
        Object.defineProperty(engine, "supportsUniformBuffers", { value: true });
        Object.assign(engine, {
            _storageBuffers: [],
            createStorageBuffer: create,
            updateStorageBuffer: (buffer: object, data: ArrayBufferView) => uploads.set(buffer, data.byteLength),
            createUniformBuffer: () => ({}),
            updateUniformBuffer: () => {},
            _releaseBuffer: release,
        });
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        renderer["_engine"] = engine;
        renderer.occlusionCulling = false;
        renderer["_hiZLevels"] = [];
        renderer["_hiZBuildParams"] = [];
        renderer["_accumGeneration"] = 0;
        for (const name of ["_preprocessCs", "_splatCs", "_resolveCs", "_hiZBuildCs"] as const) {
            renderer[name] = Object.create(ComputeShader.prototype) as ComputeShader;
            vi.spyOn(renderer[name], "setStorageBuffer").mockImplementation(() => {});
        }
        const cleanup = () => {
            renderer["_imageBuffer"]?.dispose();
            renderer["_accumBuffer"]?.dispose();
            renderer["_accumDepth"]?.dispose();
            renderer["_accumCount"]?.dispose();
            renderer["_hiZ"]?.dispose();
            for (const params of renderer["_hiZBuildParams"]) {
                params.dispose();
            }
            engine.dispose();
        };
        onTestFinished(cleanup);

        renderer["_ensurePixelBuffers"](3840, 2160, 3840, 2160);
        const inert = renderer["_hiZ"]!;
        const inertNative = inert.getBuffer();
        expect(inert.getBuffer().capacity).toBe(4);
        expect(uploads.get(inert.getBuffer())).toBe(4);
        expect(renderer["_hiZLevels"]).toEqual([]);
        expect(renderer["_hiZBuildParams"]).toEqual([]);
        const allocations = create.mock.calls.length;
        renderer["_ensurePixelBuffers"](3840, 2160, 3840, 2160);
        expect(create).toHaveBeenCalledTimes(allocations);
        renderer["_ensurePixelBuffers"](64, 32, 64, 32);
        expect(renderer["_hiZ"]).toBe(inert);

        renderer.occlusionCulling = true;
        renderer["_ensurePixelBuffers"](64, 32, 64, 32);
        const pyramid = renderer["_hiZ"]!;
        expect(release).toHaveBeenCalledWith(inertNative);
        expect(pyramid.getBuffer().capacity).toBe(2731 * 4);
        expect(renderer["_hiZLevels"]).toHaveLength(7);
        expect(renderer["_hiZBuildParams"]).toHaveLength(6);
        const levelParams = renderer["_hiZBuildParams"].slice();
        renderer["_ensurePixelBuffers"](64, 32, 64, 32);
        expect(renderer["_hiZ"]).toBe(pyramid);
        expect(renderer["_hiZBuildParams"]).toEqual(levelParams);
        const disposeParams = levelParams.map((params) => vi.spyOn(params, "dispose"));
        renderer["_ensurePixelBuffers"](32, 16, 32, 16);
        expect(renderer["_hiZ"]).not.toBe(pyramid);
        expect(renderer["_hiZ"]!.getBuffer().capacity).toBe(683 * 4);
        expect(renderer["_hiZBuildParams"]).toHaveLength(5);
        disposeParams.forEach((dispose) => expect(dispose).toHaveBeenCalledOnce());

        const resizedParams = renderer["_hiZBuildParams"].map((params) => vi.spyOn(params, "dispose"));
        renderer["_boundHiZParams"] = renderer["_hiZBuildParams"][0];
        renderer.occlusionCulling = false;
        renderer["_ensurePixelBuffers"](32, 16, 32, 16);
        expect(renderer["_hiZ"]!.getBuffer().capacity).toBe(4);
        expect(renderer["_hiZLevels"]).toEqual([]);
        expect(renderer["_hiZBuildParams"]).toEqual([]);
        expect(renderer["_boundHiZParams"]).toBeNull();
        resizedParams.forEach((dispose) => expect(dispose).toHaveBeenCalledOnce());
        renderer.occlusionCulling = true;
        renderer["_ensurePixelBuffers"](32, 16, 32, 16);
        expect(renderer["_hiZ"]!.getBuffer().capacity).toBe(683 * 4);
        expect(renderer["_hiZBuildParams"]).toHaveLength(5);
    });

    it("does not compile or wait for the Hi-Z reduction shader while culling is disabled", () => {
        const renderer = Object.create(GaussianPointSplattingRenderer.prototype) as GaussianPointSplattingRenderer;
        for (const name of ["_preprocessCs", "_scanBlocksCs", "_scanSumsCs", "_scanAddCs", "_partitionCs", "_splatCs", "_resolveCs", "_hiZBuildCs"] as const) {
            renderer[name] = Object.create(ComputeShader.prototype) as ComputeShader;
            vi.spyOn(renderer[name], "isReady").mockReturnValue(name !== "_hiZBuildCs");
        }
        renderer.occlusionCulling = false;
        expect(renderer.isReady()).toBe(true);
        expect(renderer["_hiZBuildCs"].isReady).not.toHaveBeenCalled();
        renderer.occlusionCulling = true;
        expect(renderer.isReady()).toBe(false);
        expect(renderer["_hiZBuildCs"].isReady).toHaveBeenCalledOnce();
    });

    it("serializes the point settings but not the internal compositors", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const controller = CreateController(mesh);
        mesh.pointSplattingScale = 2;
        mesh.pointSplattingRenderScale = 0.5;
        mesh.pointSplattingOcclusionCulling = true;
        controller["_enableColorBlit"]();
        controller["_enableDepthBlit"]();
        expect(controller["_blit"]!.doNotSerialize).toBe(true);
        expect(controller["_depthBlit"]!.doNotSerialize).toBe(true);
        expect(controller["_blitMesh"]!.doNotSerialize).toBe(true);
        expect(controller["_depthBlitMesh"]!.doNotSerialize).toBe(true);
        // The color compositor blends without forcing depth writes.
        expect(controller["_blit"]!.needAlphaBlending()).toBe(true);
        expect(controller["_blit"]!.forceDepthWrite).toBe(false);

        const parsed = GaussianSplattingMesh.Parse(mesh.serialize(), scene);
        expect(parsed.pointSplattingScale).toBe(2);
        expect(parsed.pointSplattingRenderScale).toBe(0.5);
        expect(parsed.pointSplattingOcclusionCulling).toBe(true);

        scene.dispose();
        engine.dispose();
    });
});
