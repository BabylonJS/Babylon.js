import { describe, expect, it, vi } from "vitest";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { StereoscopicFreeCamera } from "core/Cameras/Stereoscopic/stereoscopicFreeCamera";
import { VertexBuffer } from "core/Buffers/buffer";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { backbufferColorTextureHandle, backbufferDepthStencilTextureHandle } from "core/FrameGraph/frameGraphTypes";
import { FrameGraphGlowLayerTask } from "core/FrameGraph/Tasks/Layers/glowLayerTask";
import { FrameGraphObjectRendererTask } from "core/FrameGraph/Tasks/Rendering/objectRendererTask";
import { FrameGraphClearTextureTask } from "core/FrameGraph/Tasks/Texture/clearTextureTask";
import { Effect } from "core/Materials/effect";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Color3, Color4 } from "core/Maths/math.color";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { SubMesh } from "core/Meshes/subMesh";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { Skeleton } from "core/Bones/skeleton";
import { Bone } from "core/Bones/bone";
import { GlowLayer } from "core/Layers/glowLayer";
import { HighlightLayer } from "core/Layers/highlightLayer";
import { ThinGlowLayer } from "core/Layers/thinGlowLayer";
import { ShaderStore } from "core/Engines/shaderStore";
import { Scene } from "core/scene";
import "core/Engines/AbstractEngine/abstractEngine.alpha";
import "core/Engines/Extensions/engine.alpha";
import "core/Engines/Extensions/engine.multiRender";
import "core/Layers/effectLayerSceneComponent";
import "core/Meshes/instancedMesh";
import "core/Meshes/thinInstanceMesh";
import "core/Rendering/boundingBoxRenderer";
import "core/Shaders/glowMapMerge.vertex";
import "core/ShadersWGSL/glowMapMerge.vertex";

interface IMergeBoundsCapture {
    mergeBoundsCalls: Array<[number, number, number, number]>;
    composeDrawCount: number;
}

function createSceneWithGlow(options?: ConstructorParameters<typeof GlowLayer>[2]) {
    const engine = new NullEngine({
        renderWidth: 1024,
        renderHeight: 1024,
        textureSize: 512,
        deterministicLockstep: false,
        lockstepMaxSteps: 1,
    });
    const scene = new Scene(engine);
    const camera = new FreeCamera("cam", new Vector3(0, 0, -10), scene);
    camera.setTarget(Vector3.Zero());
    const glow = new GlowLayer("glow", scene, { mainTextureRatio: 0.5, blurKernelSize: 32, ...options });
    return { engine, scene, camera, glow };
}

async function warmScene(scene: Scene): Promise<void> {
    scene.render();
    await vi.dynamicImportSettled();
    scene.render();
    await vi.dynamicImportSettled();
}

function renderAndCaptureCompose(scene: Scene, engine: NullEngine, glow: GlowLayer): IMergeBoundsCapture {
    const mergeBoundsCalls: Array<[number, number, number, number]> = [];
    let inCompose = false;
    let composeDrawCount = 0;

    const beforeObs = glow.onBeforeComposeObservable.add(() => {
        inCompose = true;
    });
    const afterObs = glow.onAfterComposeObservable.add(() => {
        inCompose = false;
    });

    const setFloat4Spy = vi.spyOn(Effect.prototype, "setFloat4").mockImplementation(function (this: Effect, uniformName: string, x: number, y: number, z: number, w: number) {
        if (inCompose && uniformName === "mergeBounds") {
            mergeBoundsCalls.push([x, y, z, w]);
        }
        return this;
    });

    const origDraw = engine.drawElementsType.bind(engine);
    const drawSpy = vi.spyOn(engine, "drawElementsType").mockImplementation((fillMode, indexStart, indexCount, instancesCount) => {
        if (inCompose) {
            composeDrawCount++;
        }
        return origDraw(fillMode, indexStart, indexCount, instancesCount);
    });

    try {
        scene.render();
    } finally {
        glow.onBeforeComposeObservable.remove(beforeObs);
        glow.onAfterComposeObservable.remove(afterObs);
        setFloat4Spy.mockRestore();
        drawSpy.mockRestore();
    }

    return { mergeBoundsCalls, composeDrawCount };
}

function createBox(name: string, scene: Scene, position: Vector3, size: number, emissive?: Color3) {
    const mesh = MeshBuilder.CreateBox(name, { size }, scene);
    mesh.position.copyFrom(position);
    const mat = new StandardMaterial(`${name}-mat`, scene);
    if (emissive) {
        mat.emissiveColor = emissive;
    }
    mesh.material = mat;
    return { mesh, mat };
}

describe("ThinGlowLayer mergeBounds optimization", () => {
    it("computes tight padded NDC sub-rect bounds for sparse emissive meshes and ignores non-emissive occluders", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            // Small glowing mesh in upper-right quadrant
            const { mesh: emitter } = createBox("emitter", scene, new Vector3(2, 1.5, 0), 0.5, new Color3(1, 0.5, 0));
            // Large non-emissive occluder in lower-left quadrant — must NOT expand mergeBounds
            createBox("occluder", scene, new Vector3(-2.5, -2, 0), 2.0);

            // Warm async shader imports and initial blur pass so steady-state merge runs
            await warmScene(scene);
            const capture = renderAndCaptureCompose(scene, engine, glow);

            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toHaveLength(1);

            const [halfWMinus1, halfHMinus1, centerX, centerY] = capture.mergeBoundsCalls[0];
            const halfW = halfWMinus1 + 1;
            const halfH = halfHMinus1 + 1;

            // Strictly tighter than fullscreen
            expect(halfW).toBeGreaterThan(0);
            expect(halfW).toBeLessThan(0.5);
            expect(halfH).toBeGreaterThan(0);
            expect(halfH).toBeLessThan(0.5);

            // Centered in upper-right quadrant (not pulled into lower-left by occluder)
            expect(centerX).toBeGreaterThan(0.2);
            expect(centerY).toBeGreaterThan(0.1);

            // Must strictly contain the projected box corners plus blur kernel padding
            emitter.computeWorldMatrix(true);
            const vp = scene.getTransformMatrix();
            const corners = emitter.getBoundingInfo().boundingBox.vectorsWorld;
            const minX = centerX - halfW;
            const maxX = centerX + halfW;
            const minY = centerY - halfH;
            const maxY = centerY + halfH;
            for (const c of corners) {
                const ndc = Vector3.TransformCoordinates(c, vp);
                expect(ndc.x).toBeGreaterThan(minX);
                expect(ndc.x).toBeLessThan(maxX);
                expect(ndc.y).toBeGreaterThan(minY);
                expect(ndc.y).toBeLessThan(maxY);
            }
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("skips the compose draw call when no emitting meshes are visible under ALPHA_ADD", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            const { mesh, mat } = createBox("occluder", scene, new Vector3(0, 0, 0), 1.0);
            await warmScene(scene);

            // Pure black non-emissive mesh -> skip compose draw
            const noEmitter = renderAndCaptureCompose(scene, engine, glow);
            expect(noEmitter.composeDrawCount).toBe(0);

            // Enabling emission draws with tight bounds
            mat.emissiveColor = new Color3(0, 1, 0);
            const withEmitter = renderAndCaptureCompose(scene, engine, glow);
            expect(withEmitter.composeDrawCount).toBe(1);
            expect(withEmitter.mergeBoundsCalls[0][0]).toBeLessThan(0);

            // Per-mesh glow intensity 0 -> skip compose draw again
            glow.setEffectIntensity(mesh, 0);
            const zeroIntensity = renderAndCaptureCompose(scene, engine, glow);
            expect(zeroIntensity.composeDrawCount).toBe(0);

            // Off-screen emitter -> skip compose draw
            glow.setEffectIntensity(mesh, 1);
            mesh.position.set(100, 0, 0);
            mesh.alwaysSelectAsActiveMesh = true;
            const offScreen = renderAndCaptureCompose(scene, engine, glow);
            expect(offScreen.composeDrawCount).toBe(0);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("preserves emitting bounds across multiple rendering groups", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            const { mesh: emitter } = createBox("emitterG0", scene, new Vector3(1.5, 0, 0), 0.5, new Color3(1, 0, 0));
            emitter.renderingGroupId = 0;

            const { mesh: occluder } = createBox("occluderG1", scene, new Vector3(-2, 0, 0), 1.0);
            occluder.renderingGroupId = 1;

            await warmScene(scene);
            const capture = renderAndCaptureCompose(scene, engine, glow);

            // Group 1 must NOT reset group 0's emissive bounds
            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toHaveLength(1);
            expect(capture.mergeBoundsCalls[0][2]).toBeGreaterThan(0.1);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it.each([
        Constants.ALPHA_EQUATION_SUBSTRACT,
        Constants.ALPHA_EQUATION_REVERSE_SUBTRACT,
        Constants.ALPHA_EQUATION_MIN,
        Constants.ALPHA_EQUATION_MAX,
        Constants.ALPHA_EQUATION_DARKEN,
    ])("falls back to fullscreen when a non-additive blend equation (%s) is active at compose", async (equation) => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            createBox("occluderOnly", scene, new Vector3(0, 0, 0), 1.0);
            await warmScene(scene);

            glow.onBeforeComposeObservable.add(() => {
                engine.setAlphaMode(Constants.ALPHA_ADD);
                engine.setAlphaEquation(equation);
            });
            glow.onAfterComposeObservable.add(() => {
                engine.setAlphaEquation(Constants.ALPHA_EQUATION_ADD);
            });

            // Even with 0 emitting meshes, a custom equation (e.g. MIN / REVERSE_SUBTRACT) can modify zero pixels -> must NOT skip and must use fullscreen
            const capture = renderAndCaptureCompose(scene, engine, glow);
            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it.each([Constants.ALPHA_COMBINE, Constants.ALPHA_ONEONE_ONEONE, Constants.ALPHA_MULTIPLY, Constants.ALPHA_SUBTRACT])(
        "falls back to fullscreen for non-additive-no-op alphaBlendingMode (%s)",
        async (alphaBlendingMode) => {
            const { engine, scene, glow } = createSceneWithGlow({ alphaBlendingMode });
            try {
                createBox("sparse", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                await warmScene(scene);

                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }
    );

    it("falls back to fullscreen when neutralColor has non-zero RGB", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            glow.neutralColor = new Color4(0.05, 0, 0, 1);
            await warmScene(scene);

            const capture = renderAndCaptureCompose(scene, engine, glow);
            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("falls back to fullscreen for near-plane-straddling, thin-instanced, skinned, morphed, infinite-distance, custom-material, bounding-box, and snapshot-rendered emitters", async () => {
        // 1. Straddling camera eye plane (w <= 0)
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                createBox("straddle", scene, new Vector3(0, 0, -10), 2.0, new Color3(1, 1, 1));
                await warmScene(scene);
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 2. Thin instances
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                engine.getCaps().instancedArrays = true;
                const { mesh } = createBox("thin", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                mesh.thinInstanceAdd(Matrix.Translation(-5, -3, 0), true);
                expect(mesh.hasThinInstances).toBe(true);
                await warmScene(scene);
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 3. referenceMeshToUseItsOwnMaterial
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("ownMat", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                glow.referenceMeshToUseItsOwnMaterial(mesh);
                await warmScene(scene);
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 4. infiniteDistance
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("inf", scene, new Vector3(0, 0, 5), 0.5, new Color3(1, 1, 1));
                mesh.infiniteDistance = true;
                await warmScene(scene);
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 5. Skinned mesh
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("skinned", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                const vCount = mesh.getTotalVertices();
                mesh.setVerticesData(VertexBuffer.MatricesIndicesKind, new Float32Array(vCount * 4));
                const weights = new Float32Array(vCount * 4);
                for (let i = 0; i < vCount; i++) {
                    weights[i * 4] = 1;
                }
                mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, weights);
                const skeleton = new Skeleton("skel", "skel", scene);
                new Bone("root", skeleton);
                mesh.skeleton = skeleton;
                expect(mesh.useBones).toBe(true);
                await warmScene(scene);
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 6. Morph targets
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("morphed", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                const manager = new MorphTargetManager(scene);
                const target = MorphTarget.FromMesh(mesh, "t0", 0.5);
                manager.addTarget(target);
                mesh.morphTargetManager = manager;
                await warmScene(scene);
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 7. showBoundingBox (when enableBoundingBoxRendering is on vs off and disableBoundingBoxesFromEffectLayer is false vs true)
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("bbox", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                mesh.showBoundingBox = true;
                await warmScene(scene);

                // With enableBoundingBoxRendering off (default), no boxes are queued for the layer pass -> tight bounds
                const disabledBBoxPassCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(disabledBBoxPassCapture.mergeBoundsCalls[0][0]).toBeLessThan(0);

                // With enableBoundingBoxRendering on, boxes are queued -> fullscreen fallback
                glow.mainTexture.enableBoundingBoxRendering = true;
                const fallbackCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(fallbackCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                glow.disableBoundingBoxesFromEffectLayer = true;
                const tightCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(tightCapture.mergeBoundsCalls[0][0]).toBeLessThan(0);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 8. snapshotRendering
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                createBox("snap", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                await warmScene(scene);

                // First confirm normal render produces tight bounds
                const tight = renderAndCaptureCompose(scene, engine, glow);
                expect(tight.mergeBoundsCalls[0][0]).toBeLessThan(0);

                // With snapshotRendering active, compose must fall back to fullscreen
                const snapSpy = vi.spyOn(engine, "snapshotRendering", "get").mockReturnValue(true);
                const calls: Array<[number, number, number, number]> = [];
                const setFloat4Spy = vi.spyOn(Effect.prototype, "setFloat4").mockImplementation(function (this: Effect, name: string, x: number, y: number, z: number, w: number) {
                    if (name === "mergeBounds") {
                        calls.push([x, y, z, w]);
                    }
                    return this;
                });
                try {
                    glow.render();
                    expect(calls).toEqual([[0, 0, 0, 0]]);
                } finally {
                    setFloat4Spy.mockRestore();
                    snapSpy.mockRestore();
                }
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }
    });

    it("unions bounds across instanced emitting meshes", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            const { mesh: master } = createBox("master", scene, new Vector3(-2, 1, 0), 0.4, new Color3(1, 0, 1));
            const inst = master.createInstance("inst");
            inst.position.set(2, 1, 0);

            await warmScene(scene);
            const capture = renderAndCaptureCompose(scene, engine, glow);

            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toHaveLength(1);
            const [halfWMinus1, halfHMinus1, centerX, centerY] = capture.mergeBoundsCalls[0];
            const halfW = halfWMinus1 + 1;
            const halfH = halfHMinus1 + 1;

            // Spans symmetrically across X around 0, stays tight vertically in upper half
            expect(Math.abs(centerX)).toBeLessThan(0.05);
            expect(centerY).toBeGreaterThan(0.1);
            expect(halfH).toBeLessThan(0.5);
            expect(halfW).toBeGreaterThan(0.4);
            expect(halfW).toBeLessThan(0.95);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("snaps near-fullscreen coverage (>= 90%) back to identity bounds (0, 0, 0, 0)", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            createBox("huge", scene, new Vector3(0, 0, 0), 12, new Color3(1, 1, 1));
            await warmScene(scene);
            const capture = renderAndCaptureCompose(scene, engine, glow);

            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("stops projecting remaining emitters once accumulated bounds already reach >= 90% NDC coverage", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            createBox("huge", scene, new Vector3(0, 0, 0), 12, new Color3(1, 1, 1));
            for (let i = 0; i < 40; i++) {
                createBox(`extra${i}`, scene, new Vector3((i % 5) - 2, Math.floor(i / 5) - 4, 0), 0.3, new Color3(1, 0.5, 0.2));
            }
            await warmScene(scene);

            const thin = (glow as any)._thinEffectLayer;
            const projSpy = vi.spyOn(thin, "_accumulateProjectedBounds");
            const capture = renderAndCaptureCompose(scene, engine, glow);

            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            // The first huge emitter already covers >= 90% of NDC area, so the remaining 40 emitters are skipped.
            expect(projSpy).toHaveBeenCalledTimes(1);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("defaults to fullscreen bounds when ThinGlowLayer.compose() is invoked without a tracked objectRenderer pass", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const thinGlow = new ThinGlowLayer("thin", scene, undefined, true);
            thinGlow.bindTexturesForCompose = () => {};
            thinGlow.isLayerReady();
            await vi.dynamicImportSettled();
            expect(thinGlow.isLayerReady()).toBe(true);

            const calls: Array<[number, number, number, number]> = [];
            const spy = vi.spyOn(Effect.prototype, "setFloat4").mockImplementation(function (this: Effect, name: string, x: number, y: number, z: number, w: number) {
                if (name === "mergeBounds") {
                    calls.push([x, y, z, w]);
                }
                return this;
            });

            try {
                expect(thinGlow.compose()).toBe(true);
                expect(calls).toEqual([[0, 0, 0, 0]]);
            } finally {
                spy.mockRestore();
                thinGlow.dispose();
            }
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("gates mergeBounds behind #ifdef EMISSIVE so HighlightLayer and SelectionOutlineLayer shaders stay untouched", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const highlight = new HighlightLayer("hl", scene);
            const hlEffect = (highlight as any)._thinEffectLayer._createMergeEffect();
            expect(hlEffect.getUniformNames()).not.toContain("mergeBounds");

            const glsl = ShaderStore.ShadersStore["glowMapMergeVertexShader"];
            const wgsl = ShaderStore.ShadersStoreWGSL["glowMapMergeVertexShader"];
            expect(glsl).toContain("#ifdef EMISSIVE");
            expect(glsl).toContain("uniform vec4 mergeBounds;");
            expect(wgsl).toContain("#ifdef EMISSIVE");
            expect(wgsl).toContain("uniform mergeBounds: vec4f;");

            hlEffect.dispose();
            highlight.dispose();
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("projects the LOD mesh's own geometry extents rather than the master mesh's bounding info (Glow layer and LODs)", async () => {
        const { engine, scene, camera, glow } = createSceneWithGlow();
        try {
            camera.position.set(0, 7, -10);
            camera.setTarget(new Vector3(0, 3, 0));

            const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 16 }, scene);
            sphere.position.y = 1;

            const sphere2 = MeshBuilder.CreateSphere("sphere2", { diameter: 2, segments: 16 }, scene);
            sphere2.position.y = 1;
            sphere2.position.z = 20;

            // LOD mesh is 5x larger than master sphere2; sphere2.getBoundingInfo() is [-1, 1], box geometry is [-5, 5].
            const lodBox = MeshBuilder.CreateBox("box", { size: 10 }, scene);
            sphere2.addLODLevel(20, lodBox);

            glow.customEmissiveColorSelector = (_mesh, _subMesh, _material, result) => {
                result.set(0, 1, 0, 1);
            };

            await warmScene(scene);
            const capture = renderAndCaptureCompose(scene, engine, glow);

            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toHaveLength(1);

            const [halfWMinus1, halfHMinus1, centerX, centerY] = capture.mergeBoundsCalls[0];
            const halfW = halfWMinus1 + 1;
            const halfH = halfHMinus1 + 1;
            const minX = centerX - halfW;
            const maxX = centerX + halfW;
            const minY = centerY - halfH;
            const maxY = centerY + halfH;

            // Strictly contains all 8 corners of the 10x10x10 LOD box at sphere2's world transform
            sphere2.computeWorldMatrix(true);
            const mvp = sphere2.getWorldMatrix().multiply(scene.getTransformMatrix());
            const ext = lodBox.geometry!.extend;
            for (let i = 0; i < 8; i++) {
                const corner = new Vector3(
                    (i & 1) === 0 ? ext.minimum.x : ext.maximum.x,
                    (i & 2) === 0 ? ext.minimum.y : ext.maximum.y,
                    (i & 4) === 0 ? ext.minimum.z : ext.maximum.z
                );
                const ndc = Vector3.TransformCoordinates(corner, mvp);
                expect(ndc.x).toBeGreaterThanOrEqual(minX);
                expect(ndc.x).toBeLessThanOrEqual(maxX);
                expect(ndc.y).toBeGreaterThanOrEqual(minY);
                expect(ndc.y).toBeLessThanOrEqual(maxY);
            }
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps tight bounds that contain an instanced LOD mesh's actual geometry extents", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            const master = MeshBuilder.CreateSphere("master", { diameter: 0.4, segments: 8 }, scene);
            master.position.set(2, 1, 20);
            const mat = new StandardMaterial("lodMat", scene);
            mat.emissiveColor = new Color3(0, 1, 0.5);
            master.material = mat;

            const lodBox = MeshBuilder.CreateBox("lodBox", { size: 3 }, scene);
            lodBox.material = mat;
            master.addLODLevel(15, lodBox);

            const inst = master.createInstance("inst");
            inst.position.set(6, 1, 20);

            await warmScene(scene);
            const capture = renderAndCaptureCompose(scene, engine, glow);

            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toHaveLength(1);

            const [halfWMinus1, halfHMinus1, centerX, centerY] = capture.mergeBoundsCalls[0];
            const halfW = halfWMinus1 + 1;
            const halfH = halfHMinus1 + 1;
            // Still tighter than fullscreen
            expect(halfW * halfH).toBeLessThan(0.9);

            const minX = centerX - halfW;
            const maxX = centerX + halfW;
            const minY = centerY - halfH;
            const maxY = centerY + halfH;

            const vp = scene.getTransformMatrix();
            const ext = lodBox.geometry!.extend;
            for (const target of [master, inst]) {
                target.computeWorldMatrix(true);
                const mvp = target.getWorldMatrix().multiply(vp);
                for (let i = 0; i < 8; i++) {
                    const corner = new Vector3(
                        (i & 1) === 0 ? ext.minimum.x : ext.maximum.x,
                        (i & 2) === 0 ? ext.minimum.y : ext.maximum.y,
                        (i & 4) === 0 ? ext.minimum.z : ext.maximum.z
                    );
                    const ndc = Vector3.TransformCoordinates(corner, mvp);
                    expect(ndc.x).toBeGreaterThanOrEqual(minX);
                    expect(ndc.x).toBeLessThanOrEqual(maxX);
                    expect(ndc.y).toBeGreaterThanOrEqual(minY);
                    expect(ndc.y).toBeLessThanOrEqual(maxY);
                }
            }
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("covers an updatable LOD mesh enlarged without updateExtends via its own bounding info (including dirty flag resolution)", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            const master = MeshBuilder.CreateSphere("master", { diameter: 0.5, segments: 8 }, scene);
            master.position.set(1, 0.5, 20);
            const mat = new StandardMaterial("updatableLodMat", scene);
            mat.emissiveColor = new Color3(0, 1, 0.5);
            master.material = mat;

            const lodMesh = MeshBuilder.CreateBox("updatableLod", { size: 1, updatable: true }, scene);
            lodMesh.material = mat;
            master.addLODLevel(15, lodMesh);

            await warmScene(scene);

            // Enlarge LOD vertex positions WITHOUT updateExtends so geometry.extend remains the old [-0.5, 0.5]
            const originalPositions = lodMesh.getVerticesData(VertexBuffer.PositionKind)!;
            const enlargedPositions = new Float32Array(originalPositions.length);
            for (let i = 0; i < originalPositions.length; i += 3) {
                enlargedPositions[i] = originalPositions[i] * 8 + 2;
                enlargedPositions[i + 1] = originalPositions[i + 1] * 6 + 1;
                enlargedPositions[i + 2] = originalPositions[i + 2] * 2;
            }
            lodMesh.updateVerticesData(VertexBuffer.PositionKind, enlargedPositions, false);
            lodMesh.refreshBoundingInfo();

            // Confirm geometry.extend stayed stale at the initial box size
            expect(lodMesh.geometry!.extend.maximum.x).toBeCloseTo(0.5, 5);
            expect(lodMesh.geometry!.extend.minimum.x).toBeCloseTo(-0.5, 5);

            const masterMinBefore = master.getBoundingInfo().minimum.clone();
            const masterMaxBefore = master.getBoundingInfo().maximum.clone();

            const assertContainsCurrentVertices = (capture: IMergeBoundsCapture) => {
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toHaveLength(1);

                const [halfWMinus1, halfHMinus1, centerX, centerY] = capture.mergeBoundsCalls[0];
                const halfW = halfWMinus1 + 1;
                const halfH = halfHMinus1 + 1;
                // Still strictly tighter than fullscreen
                expect(halfW * halfH).toBeLessThan(0.9);

                const minX = centerX - halfW;
                const maxX = centerX + halfW;
                const minY = centerY - halfH;
                const maxY = centerY + halfH;

                // Derive expected NDC rect directly from the current vertex positions at master's world transform
                master.computeWorldMatrix(true);
                const mvp = master.getWorldMatrix().multiply(scene.getTransformMatrix());
                const currentPositions = lodMesh.getVerticesData(VertexBuffer.PositionKind)!;
                const vertex = new Vector3();
                for (let i = 0; i < currentPositions.length; i += 3) {
                    vertex.set(currentPositions[i], currentPositions[i + 1], currentPositions[i + 2]);
                    const ndc = Vector3.TransformCoordinates(vertex, mvp);
                    expect(ndc.x).toBeGreaterThanOrEqual(minX);
                    expect(ndc.x).toBeLessThanOrEqual(maxX);
                    expect(ndc.y).toBeGreaterThanOrEqual(minY);
                    expect(ndc.y).toBeLessThanOrEqual(maxY);
                }
            };

            const capture = renderAndCaptureCompose(scene, engine, glow);
            assertContainsCurrentVertices(capture);

            // Explicitly mark the LOD's own bounding info dirty and verify it resolves cleanly without mutating _masterMesh
            (lodMesh as any)._boundingInfoIsDirty = true;
            const dirtyCapture = renderAndCaptureCompose(scene, engine, glow);
            assertContainsCurrentVertices(dirtyCapture);
            expect((lodMesh as any)._boundingInfoIsDirty).toBe(false);
            expect(master.getBoundingInfo().minimum.equalsWithEpsilon(masterMinBefore, 1e-5)).toBe(true);
            expect(master.getBoundingInfo().maximum.equalsWithEpsilon(masterMaxBefore, 1e-5)).toBe(true);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("covers an updatable LOD mesh enlarged with updateExtends=true after addLODLevel", async () => {
        const { engine, scene, glow } = createSceneWithGlow();
        try {
            const master = MeshBuilder.CreateSphere("master", { diameter: 0.5, segments: 8 }, scene);
            master.position.set(-1, -0.5, 20);
            const mat = new StandardMaterial("updatableLodExtMat", scene);
            mat.emissiveColor = new Color3(1, 0.5, 0);
            master.material = mat;

            const lodMesh = MeshBuilder.CreateBox("updatableLodExt", { size: 1, updatable: true }, scene);
            lodMesh.material = mat;
            master.addLODLevel(15, lodMesh);

            await warmScene(scene);

            // Geometry.updateVerticesData(..., true) updates _masterMesh._boundingInfo via mesh.getBoundingInfo(),
            // leaving lodMesh._boundingInfo at the old [-0.5, 0.5] while geometry.extend has the enlarged bounds.
            const originalPositions = lodMesh.getVerticesData(VertexBuffer.PositionKind)!;
            const enlargedPositions = new Float32Array(originalPositions.length);
            for (let i = 0; i < originalPositions.length; i += 3) {
                enlargedPositions[i] = originalPositions[i] * 8 - 1.5;
                enlargedPositions[i + 1] = originalPositions[i + 1] * 6 - 1;
                enlargedPositions[i + 2] = originalPositions[i + 2] * 2;
            }
            lodMesh.updateVerticesData(VertexBuffer.PositionKind, enlargedPositions, true);
            expect((lodMesh as any)._boundingInfo.maximum.x).toBeCloseTo(0.5, 5);
            expect(lodMesh.geometry!.extend.maximum.x).toBeCloseTo(2.5, 5);

            const capture = renderAndCaptureCompose(scene, engine, glow);
            expect(capture.composeDrawCount).toBe(1);
            expect(capture.mergeBoundsCalls).toHaveLength(1);

            const [halfWMinus1, halfHMinus1, centerX, centerY] = capture.mergeBoundsCalls[0];
            const halfW = halfWMinus1 + 1;
            const halfH = halfHMinus1 + 1;
            expect(halfW * halfH).toBeLessThan(0.9);

            const minX = centerX - halfW;
            const maxX = centerX + halfW;
            const minY = centerY - halfH;
            const maxY = centerY + halfH;

            master.computeWorldMatrix(true);
            const mvp = master.getWorldMatrix().multiply(scene.getTransformMatrix());
            const currentPositions = lodMesh.getVerticesData(VertexBuffer.PositionKind)!;
            const vertex = new Vector3();
            for (let i = 0; i < currentPositions.length; i += 3) {
                vertex.set(currentPositions[i], currentPositions[i + 1], currentPositions[i + 2]);
                const ndc = Vector3.TransformCoordinates(vertex, mvp);
                expect(ndc.x).toBeGreaterThanOrEqual(minX);
                expect(ndc.x).toBeLessThanOrEqual(maxX);
                expect(ndc.y).toBeGreaterThanOrEqual(minY);
                expect(ndc.y).toBeLessThanOrEqual(maxY);
            }
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("falls back to fullscreen when an LOD mesh has no own _boundingInfo and preserves multi-submesh LOD world bounds when resolving dirty state", async () => {
        // 1. Missing own _boundingInfo (both clean and dirty) must fall back to fullscreen without fabricating a zero box
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const master = MeshBuilder.CreateSphere("master", { diameter: 0.5, segments: 8 }, scene);
                master.position.set(1, 0.5, 20);
                const mat = new StandardMaterial("nullLodMat", scene);
                mat.emissiveColor = new Color3(0, 1, 0);
                master.material = mat;

                const lodMesh = MeshBuilder.CreateBox("nullLod", { size: 4 }, scene);
                lodMesh.material = mat;
                master.addLODLevel(15, lodMesh);

                await warmScene(scene);

                (lodMesh as any)._boundingInfo = null;
                (lodMesh as any)._boundingInfoIsDirty = false;
                const cleanNullCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(cleanNullCapture.composeDrawCount).toBe(1);
                expect(cleanNullCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
                expect((lodMesh as any)._boundingInfo).toBeNull();

                (lodMesh as any)._boundingInfoIsDirty = true;
                const dirtyNullCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(dirtyNullCapture.composeDrawCount).toBe(1);
                expect(dirtyNullCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
                expect((lodMesh as any)._boundingInfo).toBeNull();
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 2. Multi-submesh LOD keeps its submesh world bounds anchored to master when resolving _boundingInfoIsDirty
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const master = MeshBuilder.CreateSphere("masterMulti", { diameter: 0.5, segments: 8 }, scene);
                master.position.set(2, 1, 20);
                const mat = new StandardMaterial("multiLodMat", scene);
                mat.emissiveColor = new Color3(0, 1, 1);
                master.material = mat;

                const lodMesh = MeshBuilder.CreateBox("multiLod", { size: 3 }, scene);
                lodMesh.material = mat;
                const vCount = lodMesh.getTotalVertices();
                const iCount = lodMesh.getTotalIndices();
                const half = Math.floor(iCount / 6) * 3;
                lodMesh.releaseSubMeshes();
                new SubMesh(0, 0, vCount, 0, half, lodMesh);
                new SubMesh(0, 0, vCount, half, iCount - half, lodMesh);
                master.addLODLevel(15, lodMesh);

                await warmScene(scene);

                (lodMesh as any)._boundingInfoIsDirty = true;
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls[0][0]).toBeLessThan(0);
                expect((lodMesh as any)._boundingInfoIsDirty).toBe(false);
                // Submesh world bounding boxes updated by master.getLOD() must remain at master's position, not lodMesh's origin
                expect(lodMesh.subMeshes[0].getBoundingInfo().boundingBox.centerWorld.z).toBeCloseTo(20, 3);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }
    });

    it("falls back to fullscreen in FrameGraphObjectRendererTask for side-by-side stereo rig cameras and partial viewports", async () => {
        async function runFrameGraphGlow(cameraFactory: (scene: Scene) => Camera): Promise<IMergeBoundsCapture> {
            const engine = new NullEngine({
                renderWidth: 1024,
                renderHeight: 1024,
                textureSize: 512,
                deterministicLockstep: false,
                lockstepMaxSteps: 1,
            });
            vi.spyOn(engine, "buildTextureLayout").mockImplementation((enabled) => enabled.map((value, index) => (value ? index + 1 : 0)));
            vi.spyOn(engine, "_createInternalTexture").mockImplementation((size, _options, _delayGPUTextureCreation, source) => {
                const tex = new InternalTexture(engine, source ?? InternalTextureSource.RenderTarget);
                const w = typeof size === "number" ? size : size.width;
                const h = typeof size === "number" ? size : size.height;
                tex.width = w;
                tex.height = h;
                tex.baseWidth = w;
                tex.baseHeight = h;
                tex.isReady = true;
                return tex;
            });
            vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size) => {
                return engine._createHardwareRenderTargetWrapper(true, false, size);
            });
            vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
            vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
            const scene = new Scene(engine);
            const frameGraph = new FrameGraph(scene);
            try {
                const camera = cameraFactory(scene);
                scene.activeCamera = camera;

                const { mesh: emitter } = createBox("centeredEmitter", scene, new Vector3(0, 0, 0), 0.5, new Color3(1, 0.5, 0));

                const clearTask = new FrameGraphClearTextureTask("clear", frameGraph);
                clearTask.targetTexture = backbufferColorTextureHandle;
                clearTask.depthTexture = backbufferDepthStencilTextureHandle;
                clearTask.clearColor = true;
                clearTask.clearDepth = true;
                frameGraph.addTask(clearTask);

                const objectTask = new FrameGraphObjectRendererTask("objects", frameGraph, scene);
                objectTask.targetTexture = clearTask.outputTexture;
                objectTask.depthTexture = clearTask.outputDepthTexture;
                objectTask.camera = camera;
                objectTask.objectList = { meshes: [emitter], particleSystems: [] };
                objectTask.renderParticles = false;
                objectTask.renderSprites = false;
                objectTask.enableBoundingBoxRendering = false;
                frameGraph.addTask(objectTask);

                const glowTask = new FrameGraphGlowLayerTask("glow", frameGraph, scene, { mainTextureRatio: 0.5, blurKernelSize: 32 });
                glowTask.targetTexture = objectTask.outputTexture;
                glowTask.objectRendererTask = objectTask;
                // Disable particles, sprites, and bounding boxes on the layer's object renderer so only multi-eye / viewport triggers fallback
                glowTask.objectRendererForLayer.renderParticles = false;
                glowTask.objectRendererForLayer.renderSprites = false;
                glowTask.objectRendererForLayer.enableBoundingBoxRendering = false;
                frameGraph.addTask(glowTask);

                await frameGraph.buildAsync();
                frameGraph.execute();
                await vi.dynamicImportSettled();
                frameGraph.execute();
                await vi.dynamicImportSettled();

                const mergeBoundsCalls: Array<[number, number, number, number]> = [];
                let inCompose = false;
                let composeDrawCount = 0;

                const beforeObs = glowTask.layer.onBeforeComposeObservable.add(() => {
                    inCompose = true;
                });
                const afterObs = glowTask.layer.onAfterComposeObservable.add(() => {
                    inCompose = false;
                });
                const setFloat4Spy = vi.spyOn(Effect.prototype, "setFloat4").mockImplementation(function (
                    this: Effect,
                    uniformName: string,
                    x: number,
                    y: number,
                    z: number,
                    w: number
                ) {
                    if (inCompose && uniformName === "mergeBounds") {
                        mergeBoundsCalls.push([x, y, z, w]);
                    }
                    return this;
                });
                const origDraw = engine.drawElementsType.bind(engine);
                const drawSpy = vi.spyOn(engine, "drawElementsType").mockImplementation((fillMode, indexStart, indexCount, instancesCount) => {
                    if (inCompose) {
                        composeDrawCount++;
                    }
                    return origDraw(fillMode, indexStart, indexCount, instancesCount);
                });

                try {
                    frameGraph.execute();
                } finally {
                    glowTask.layer.onBeforeComposeObservable.remove(beforeObs);
                    glowTask.layer.onAfterComposeObservable.remove(afterObs);
                    setFloat4Spy.mockRestore();
                    drawSpy.mockRestore();
                }

                return { mergeBoundsCalls, composeDrawCount };
            } finally {
                await vi.dynamicImportSettled();
                frameGraph.dispose();
                scene.dispose();
                engine.dispose();
            }
        }

        // 1. Side-by-side stereo rig camera (non-multiview: ObjectRendererTask renders each eye into its half viewport of the shared texture)
        const stereoCapture = await runFrameGraphGlow((scene) => {
            const cam = new StereoscopicFreeCamera("stereoCam", new Vector3(0, 0, -10), 0.0637, true, scene);
            cam.setTarget(Vector3.Zero());
            return cam;
        });
        expect(stereoCapture.composeDrawCount).toBe(1);
        expect(stereoCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

        // 2. Anaglyph rig camera (full viewport per eye, still multi-eye rig rendering)
        const anaglyphCapture = await runFrameGraphGlow((scene) => {
            const cam = new FreeCamera("anaglyphCam", new Vector3(0, 0, -10), scene);
            cam.setTarget(Vector3.Zero());
            cam.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_ANAGLYPH, { interaxialDistance: 0.0637 });
            return cam;
        });
        expect(anaglyphCapture.composeDrawCount).toBe(1);
        expect(anaglyphCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

        // 3. Single non-rig camera with a partial viewport
        const partialViewportCapture = await runFrameGraphGlow((scene) => {
            const cam = new FreeCamera("partialCam", new Vector3(0, 0, -10), scene);
            cam.setTarget(Vector3.Zero());
            cam.viewport = new Viewport(0, 0, 0.5, 1);
            return cam;
        });
        expect(partialViewportCapture.composeDrawCount).toBe(1);
        expect(partialViewportCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
    });

    it("falls back to fullscreen when bounding boxes are queued for the layer pass via enableBoundingBoxRendering (including showSubMeshesBoundingBox on non-emissive or excluded meshes)", async () => {
        // 1. showSubMeshesBoundingBox on a non-emissive mesh with 0 emissive meshes must NOT skip composition
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                glow.mainTexture.enableBoundingBoxRendering = true;
                const { mesh: nonEmissive } = createBox("nonEmissive", scene, new Vector3(2, 1, 0), 1.0);
                nonEmissive.showSubMeshesBoundingBox = true;

                await warmScene(scene);
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Disabling bounding boxes from effect layer suppresses them so 0 emitters skips compose again
                glow.disableBoundingBoxesFromEffectLayer = true;
                const suppressed = renderAndCaptureCompose(scene, engine, glow);
                expect(suppressed.composeDrawCount).toBe(0);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 2. showBoundingBox on a mesh excluded from the glow layer still queues a box on the object renderer -> must fall back to fullscreen
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                glow.mainTexture.enableBoundingBoxRendering = true;
                createBox("sparseEmitter", scene, new Vector3(2, 1.5, 0), 0.5, new Color3(1, 0.5, 0));
                const { mesh: excluded } = createBox("excludedBox", scene, new Vector3(-2.5, -2, 0), 1.5, new Color3(0, 1, 0));
                excluded.showBoundingBox = true;
                glow.addExcludedMesh(excluded);

                await warmScene(scene);
                const fallbackCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(fallbackCapture.composeDrawCount).toBe(1);
                expect(fallbackCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Disabling bounding boxes from effect layer restores tight bounds around sparseEmitter
                glow.disableBoundingBoxesFromEffectLayer = true;
                const tightCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(tightCapture.composeDrawCount).toBe(1);
                expect(tightCapture.mergeBoundsCalls[0][0]).toBeLessThan(0);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }
    });

    it("falls back to fullscreen for floatingOriginMode and pointsCloud emitters", async () => {
        // 1. floatingOriginMode
        {
            const engine = new NullEngine({
                renderWidth: 1024,
                renderHeight: 1024,
                textureSize: 512,
                deterministicLockstep: false,
                lockstepMaxSteps: 1,
            });
            const scene = new Scene(engine, { useFloatingOrigin: true });
            try {
                const camera = new FreeCamera("cam", new Vector3(0, 0, -10), scene);
                camera.setTarget(Vector3.Zero());
                const glow = new GlowLayer("glow", scene, { mainTextureRatio: 0.5, blurKernelSize: 32 });
                createBox("emitter", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                await warmScene(scene);

                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 2. pointsCloud (pointSize can extend pixels beyond vertex AABB)
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mat } = createBox("points", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                mat.pointsCloud = true;
                mat.pointSize = 32;
                await warmScene(scene);

                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }
    });
});
