import { describe, expect, it, vi } from "vitest";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { StereoscopicFreeCamera } from "core/Cameras/Stereoscopic/stereoscopicFreeCamera";
import { BoundingInfo } from "core/Culling/boundingInfo";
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
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Color3, Color4 } from "core/Maths/math.color";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { SubMesh } from "core/Meshes/subMesh";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { ParticleSystem } from "core/Particles/particleSystem";
import { SolidParticleSystem } from "core/Particles/solidParticleSystem";
import { Skeleton } from "core/Bones/skeleton";
import { Bone } from "core/Bones/bone";
import { SpriteManager } from "core/Sprites/spriteManager";
import { GlowLayer } from "core/Layers/glowLayer";
import { HighlightLayer } from "core/Layers/highlightLayer";
import { ThinGlowLayer } from "core/Layers/thinGlowLayer";
import { ShaderStore } from "core/Engines/shaderStore";
import { type FloatArray, type Nullable } from "core/types";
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

            // Off-screen static emitter (even when forced into the layer pass via renderList) -> skip compose draw
            glow.setEffectIntensity(mesh, 1);
            mesh.position.set(100, 0, 0);
            glow.mainTexture.renderList = [mesh];
            const offScreen = renderAndCaptureCompose(scene, engine, glow);
            expect(offScreen.composeDrawCount).toBe(0);

            // Enabling alwaysSelectAsActiveMesh bypasses frustum culling -> conservative fullscreen fallback
            mesh.alwaysSelectAsActiveMesh = true;
            const alwaysSelected = renderAndCaptureCompose(scene, engine, glow);
            expect(alwaysSelected.composeDrawCount).toBe(1);
            expect(alwaysSelected.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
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

    it("gates mergeBounds behind EMISSIVE or MERGE_BOUNDS so HighlightLayer shaders stay untouched", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const highlight = new HighlightLayer("hl", scene);
            const hlEffect = (highlight as any)._thinEffectLayer._createMergeEffect();
            expect(hlEffect.getUniformNames()).not.toContain("mergeBounds");

            const glsl = ShaderStore.ShadersStore["glowMapMergeVertexShader"];
            const wgsl = ShaderStore.ShadersStoreWGSL["glowMapMergeVertexShader"];
            expect(glsl).toContain("#if defined(EMISSIVE) || defined(MERGE_BOUNDS)");
            expect(glsl).toContain("uniform vec4 mergeBounds;");
            expect(wgsl).toContain("#if defined(EMISSIVE) || defined(MERGE_BOUNDS)");
            expect(wgsl).toContain("uniform mergeBounds: vec4f;");

            // Verify MULTIVIEW vEyeLayer assignment runs even when EMISSIVE is defined, and multiview effect binds mergeBounds
            const mainIdx = glsl.indexOf("void main");
            const emissiveEndIdx = glsl.indexOf("#endif", glsl.indexOf("#if defined(EMISSIVE) || defined(MERGE_BOUNDS)", mainIdx));
            expect(mainIdx).toBeGreaterThan(-1);
            expect(emissiveEndIdx).toBeGreaterThan(mainIdx);
            expect(glsl.slice(emissiveEndIdx)).toMatch(/#ifdef MULTIVIEW[\s\S]*vEyeLayer\s*=\s*float\(gl_ViewID_OVR\);/);

            const glow = new GlowLayer("gl", scene);
            const mvEffect = (glow as any)._thinEffectLayer._createMultiviewMergeEffect();
            expect(mvEffect.getUniformNames()).toContain("mergeBounds");

            mvEffect.dispose();
            glow.dispose();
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

    it("falls back to fullscreen for updatable LOD meshes (with or without updateExtends) while resolving dirty bounds on static LOD meshes without mutating _masterMesh", async () => {
        // 1. Updatable LOD mesh enlarged without updateExtends -> falls back to fullscreen so vertices outside stale bounds are never cropped
        {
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

                // Enlarge LOD vertex positions WITHOUT updateExtends or refreshBoundingInfo
                const originalPositions = lodMesh.getVerticesData(VertexBuffer.PositionKind)!;
                const enlargedPositions = new Float32Array(originalPositions.length);
                for (let i = 0; i < originalPositions.length; i += 3) {
                    enlargedPositions[i] = originalPositions[i] * 8 + 2;
                    enlargedPositions[i + 1] = originalPositions[i + 1] * 6 + 1;
                    enlargedPositions[i + 2] = originalPositions[i + 2] * 2;
                }
                lodMesh.updateVerticesData(VertexBuffer.PositionKind, enlargedPositions, false);

                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 2. Updatable LOD mesh enlarged with updateExtends=true -> also falls back to fullscreen once LOD is selected
        {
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

                const originalPositions = lodMesh.getVerticesData(VertexBuffer.PositionKind)!;
                const enlargedPositions = new Float32Array(originalPositions.length);
                for (let i = 0; i < originalPositions.length; i += 3) {
                    enlargedPositions[i] = originalPositions[i] * 8 - 1.5;
                    enlargedPositions[i + 1] = originalPositions[i + 1] * 6 - 1;
                    enlargedPositions[i + 2] = originalPositions[i + 2] * 2;
                }
                lodMesh.updateVerticesData(VertexBuffer.PositionKind, enlargedPositions, true);
                master.computeWorldMatrix(true);

                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 3. Static LOD mesh keeps tight bounds and resolves _boundingInfoIsDirty via _getOwnBoundingInfo without mutating _masterMesh
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const master = MeshBuilder.CreateSphere("staticMaster", { diameter: 0.5, segments: 8 }, scene);
                master.position.set(1, 0.5, 20);
                const mat = new StandardMaterial("staticLodMat", scene);
                mat.emissiveColor = new Color3(0, 1, 0.5);
                master.material = mat;

                const lodMesh = MeshBuilder.CreateBox("staticLod", { size: 4 }, scene);
                lodMesh.material = mat;
                master.addLODLevel(15, lodMesh);

                await warmScene(scene);

                const masterMinBefore = master.getBoundingInfo().minimum.clone();
                const masterMaxBefore = master.getBoundingInfo().maximum.clone();

                (lodMesh as any)._boundingInfoIsDirty = true;
                const dirtyCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(dirtyCapture.composeDrawCount).toBe(1);
                expect(dirtyCapture.mergeBoundsCalls).toHaveLength(1);
                expect(dirtyCapture.mergeBoundsCalls[0][0]).toBeLessThan(0);
                expect((lodMesh as any)._boundingInfoIsDirty).toBe(false);
                expect(master.getBoundingInfo().minimum.equalsWithEpsilon(masterMinBefore, 1e-5)).toBe(true);
                expect(master.getBoundingInfo().maximum.equalsWithEpsilon(masterMaxBefore, 1e-5)).toBe(true);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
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

    it("falls back to fullscreen when emissive vertices move outside cached bounds (updatable buffers, SPS, alwaysSelectAsActiveMesh, and user-set/mutated bounding info)", async () => {
        // 1. Updatable position buffer updated via updateVerticesData(..., updateExtends=false) moving vertices on-screen while cached AABB stays off-screen
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const mesh = MeshBuilder.CreateBox("mutableOffscreenAabb", { size: 0.5, updatable: true }, scene);
                mesh.position.set(100, 0, 0);
                const mat = new StandardMaterial("mutableMat", scene);
                mat.emissiveColor = new Color3(1, 0.5, 0);
                mesh.material = mat;

                // Keep mesh drawn into the layer pass while its cached AABB sits far off-screen at x=100
                glow.mainTexture.renderList = [mesh];
                await warmScene(scene);

                // Move all vertices -100 on X so they draw right at screen center while cached bounds stay around x=100
                const orig = mesh.getVerticesData(VertexBuffer.PositionKind)!;
                const moved = new Float32Array(orig.length);
                for (let i = 0; i < orig.length; i += 3) {
                    moved[i] = orig[i] - 100;
                    moved[i + 1] = orig[i + 1];
                    moved[i + 2] = orig[i + 2];
                }
                mesh.updateVerticesData(VertexBuffer.PositionKind, moved, false);

                // Must compose fullscreen (must NOT skip compose or crop to stale off-screen AABB)
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Also verify updateVerticesDataDirectly triggers fullscreen fallback
                mesh.geometry!.updateVerticesDataDirectly(VertexBuffer.PositionKind, moved, 0);
                const directCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(directCapture.composeDrawCount).toBe(1);
                expect(directCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 2. SolidParticleSystem with default computeBoundingBox=false and isAlwaysVisible=true moving emissive particles outside initial bounds
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const sps = new SolidParticleSystem("sps", scene);
                const model = MeshBuilder.CreateBox("particleModel", { size: 0.2 }, scene);
                sps.addShape(model, 4);
                model.dispose();
                const spsMesh = sps.buildMesh();
                const mat = new StandardMaterial("spsMat", scene);
                mat.emissiveColor = new Color3(0, 1, 1);
                spsMesh.material = mat;
                sps.isAlwaysVisible = true;

                // Place SPS mesh off-screen while particles themselves are positioned on-screen
                spsMesh.position.set(100, 0, 0);
                sps.initParticles = () => {
                    for (let i = 0; i < sps.nbParticles; i++) {
                        sps.particles[i].position.set(-100 + i * 0.5, 0, 0);
                    }
                };
                sps.initParticles();
                sps.setParticles();

                await warmScene(scene);
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Even with isAlwaysVisible=false and renderList forcing draw, updatable position buffer still falls back to fullscreen
                sps.isAlwaysVisible = false;
                glow.mainTexture.renderList = [spsMesh];
                const nonAlwaysVisibleCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(nonAlwaysVisibleCapture.composeDrawCount).toBe(1);
                expect(nonAlwaysVisibleCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                sps.dispose();
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 3. Non-emissive updatable occluder does NOT prevent tight bounds for a static sparse emissive mesh
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                createBox("staticEmitter", scene, new Vector3(2, 1.5, 0), 0.5, new Color3(1, 0.5, 0));
                const updatableOccluder = MeshBuilder.CreateBox("updatableOccluder", { size: 1, updatable: true }, scene);
                updatableOccluder.position.set(-2, -1, 0);
                updatableOccluder.material = new StandardMaterial("occluderMat", scene);

                await warmScene(scene);
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls[0][0]).toBeLessThan(0);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 4. User-set bounding info (setBoundingInfo, buildBoundingInfo, subMesh.setBoundingInfo, in-place reConstruct, isLocked) falls back to fullscreen;
        //    refreshBoundingInfo() and convertToFlatShadedMesh() on a static mesh preserve tight bounds.
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("customBounds", scene, new Vector3(2, 1.5, 0), 0.5, new Color3(1, 1, 0));
                await warmScene(scene);

                // Baseline static mesh uses tight bounds
                const tight = renderAndCaptureCompose(scene, engine, glow);
                expect(tight.mergeBoundsCalls[0][0]).toBeLessThan(0);

                // setBoundingInfo -> fullscreen fallback
                mesh.setBoundingInfo(new BoundingInfo(new Vector3(-0.01, -0.01, -0.01), new Vector3(0.01, 0.01, 0.01)));
                const setBiCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(setBiCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // refreshBoundingInfo recomputes from immutable geometry -> tight bounds restored
                mesh.refreshBoundingInfo();
                const refreshedCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(refreshedCapture.mergeBoundsCalls[0][0]).toBeLessThan(0);

                // buildBoundingInfo -> fullscreen fallback
                mesh.buildBoundingInfo(new Vector3(-0.01, -0.01, -0.01), new Vector3(0.01, 0.01, 0.01));
                const buildBiCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(buildBiCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                mesh.refreshBoundingInfo();

                // In-place reConstruct, scale, and centerOn shrinking/shifting bounds below geometry.extend -> fullscreen fallback
                mesh.getBoundingInfo().reConstruct(new Vector3(-0.01, -0.01, -0.01), new Vector3(0.01, 0.01, 0.01));
                const shrunkCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(shrunkCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                mesh.refreshBoundingInfo();

                mesh.getBoundingInfo().scale(0.1);
                const scaledCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(scaledCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                mesh.refreshBoundingInfo();

                const origCenter = mesh.getBoundingInfo().boundingBox.center.clone();
                const origExtend = mesh.getBoundingInfo().boundingBox.extendSize.clone();
                mesh.getBoundingInfo().centerOn(origCenter.add(new Vector3(0.25, 0, 0)), origExtend);
                const shiftedCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(shiftedCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                mesh.refreshBoundingInfo();

                // Locked bounding info -> fullscreen fallback
                mesh.getBoundingInfo().isLocked = true;
                const lockedCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(lockedCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                mesh.getBoundingInfo().isLocked = false;

                // Partial subMesh.setBoundingInfo on an indexed mesh -> fullscreen fallback
                const vCount = mesh.getTotalVertices();
                const iCount = mesh.getTotalIndices();
                const half = Math.floor(iCount / 6) * 3;
                mesh.releaseSubMeshes();
                const sub0 = new SubMesh(0, 0, vCount, 0, half, mesh);
                new SubMesh(0, 0, vCount, half, iCount - half, mesh);
                const partialTight = renderAndCaptureCompose(scene, engine, glow);
                expect(partialTight.mergeBoundsCalls[0][0]).toBeLessThan(0);

                sub0.setBoundingInfo(new BoundingInfo(new Vector3(-0.01, -0.01, -0.01), new Vector3(0.01, 0.01, 0.01)));
                const subCustomCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(subCustomCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Restore a single global submesh, then convertToFlatShadedMesh uses internal setBoundingInfo -> static mesh keeps tight bounds
                mesh._createGlobalSubMesh(true);
                mesh.convertToFlatShadedMesh();
                const flatShadedCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(flatShadedCapture.mergeBoundsCalls[0][0]).toBeLessThan(0);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 5. Instanced mesh with instance.alwaysSelectAsActiveMesh = true falls back to fullscreen
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh: master } = createBox("instMaster", scene, new Vector3(-2, 1, 0), 0.4, new Color3(1, 0, 1));
                const inst = master.createInstance("alwaysActiveInst");
                inst.position.set(2, 1, 0);
                await warmScene(scene);

                const tight = renderAndCaptureCompose(scene, engine, glow);
                expect(tight.mergeBoundsCalls[0][0]).toBeLessThan(0);

                inst.alwaysSelectAsActiveMesh = true;
                const fallback = renderAndCaptureCompose(scene, engine, glow);
                expect(fallback.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }
    });

    it("falls back to fullscreen when partial submesh bounds are mutated in place (reConstruct, scale, centerOn, direct edits), unrefreshed, or stale, and restores tight bounds on refreshBoundingInfo", async () => {
        // 1. Two partial submeshes on a large static emissive mesh shrunk in place via reConstruct, scale, centerOn, direct edit, isLocked, and custom data
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("largePartial", scene, new Vector3(0.5, 0.25, 2), 4.0, new Color3(1, 0.6, 0.1));
                const vCount = mesh.getTotalVertices();
                const iCount = mesh.getTotalIndices();
                const half = Math.floor(iCount / 6) * 3;
                mesh.releaseSubMeshes();
                const sub0 = new SubMesh(0, 0, vCount, 0, half, mesh);
                const sub1 = new SubMesh(0, 0, vCount, half, iCount - half, mesh);
                expect(sub0.IsGlobal).toBe(false);
                expect(sub1.IsGlobal).toBe(false);

                await warmScene(scene);

                // Baseline untouched partial submeshes produce tight bounds covering the full mesh
                const tightCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(tightCapture.composeDrawCount).toBe(1);
                expect(tightCapture.mergeBoundsCalls).toHaveLength(1);
                const [halfWMinus1, halfHMinus1, centerX, centerY] = tightCapture.mergeBoundsCalls[0];
                const halfW = halfWMinus1 + 1;
                const halfH = halfHMinus1 + 1;
                expect(halfW).toBeLessThan(1);
                expect(halfH).toBeLessThan(1);
                expect(halfW * halfH).toBeLessThan(0.9);
                mesh.computeWorldMatrix(true);
                const vp = scene.getTransformMatrix();
                for (const c of mesh.getBoundingInfo().boundingBox.vectorsWorld) {
                    const ndc = Vector3.TransformCoordinates(c, vp);
                    expect(ndc.x).toBeGreaterThanOrEqual(centerX - halfW);
                    expect(ndc.x).toBeLessThanOrEqual(centerX + halfW);
                    expect(ndc.y).toBeGreaterThanOrEqual(centerY - halfH);
                    expect(ndc.y).toBeLessThanOrEqual(centerY + halfH);
                }

                // Shrink BOTH partial submesh boxes in place with reConstruct, keeping their centers in view
                for (const sub of [sub0, sub1]) {
                    const bi = sub.getBoundingInfo();
                    const center = bi.boundingBox.center.clone();
                    const eps = new Vector3(0.05, 0.05, 0.05);
                    bi.reConstruct(center.subtract(eps), center.add(eps), mesh.getWorldMatrix());
                    expect(sub._hasCustomBoundingInfo).toBe(false);
                }
                const reConstructCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(reConstructCapture.composeDrawCount).toBe(1);
                expect(reConstructCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Refreshing partial submeshes from geometry restores tight bounds
                sub0.refreshBoundingInfo();
                sub1.refreshBoundingInfo();
                const refreshedCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(refreshedCapture.composeDrawCount).toBe(1);
                expect(refreshedCapture.mergeBoundsCalls[0][0]).toBeLessThan(0);

                // In-place scale(< 1) on a partial submesh falls back to fullscreen
                sub0.getBoundingInfo().scale(0.1);
                const scaledCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(scaledCapture.composeDrawCount).toBe(1);
                expect(scaledCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // mesh.refreshBoundingInfo() restores tight bounds for partial submeshes too
                mesh.refreshBoundingInfo();
                const meshRefreshedCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(meshRefreshedCapture.mergeBoundsCalls[0][0]).toBeLessThan(0);

                // In-place centerOn shifting a partial submesh box falls back to fullscreen
                const sub0Bb = sub0.getBoundingInfo().boundingBox;
                sub0.getBoundingInfo().centerOn(sub0Bb.center.add(new Vector3(0.5, 0, 0)), sub0Bb.extendSize.clone());
                const centerOnCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(centerOnCapture.composeDrawCount).toBe(1);
                expect(centerOnCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                sub0.refreshBoundingInfo();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls[0][0]).toBeLessThan(0);

                // Direct boundingBox.minimum mutation on a partial submesh falls back to fullscreen
                sub1.getBoundingInfo().boundingBox.minimum.addInPlaceFromFloats(0.5, 0.5, 0.5);
                const directEditCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(directEditCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                sub1.refreshBoundingInfo();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls[0][0]).toBeLessThan(0);

                // Locked partial submesh boundingInfo falls back to fullscreen
                sub1.getBoundingInfo().isLocked = true;
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
                sub1.getBoundingInfo().isLocked = false;
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls[0][0]).toBeLessThan(0);

                // Custom caller-supplied data to subMesh.refreshBoundingInfo(data) clears snapshot -> fullscreen fallback
                sub0.refreshBoundingInfo(new Float32Array(vCount * 3));
                expect(sub0._geometryBoundingSnapshot).toBeNull();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                sub0.refreshBoundingInfo();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls[0][0]).toBeLessThan(0);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 2. Partial submeshes created with createBoundingBox = false (no geometry snapshot) fall back to fullscreen until refreshed
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("noBBoxPartial", scene, new Vector3(0.5, 0.25, 2), 4.0, new Color3(0.2, 1, 0.6));
                await warmScene(scene);

                const vCount = mesh.getTotalVertices();
                const iCount = mesh.getTotalIndices();
                const half = Math.floor(iCount / 6) * 3;
                mesh.releaseSubMeshes();
                const sub0 = new SubMesh(0, 0, vCount, 0, half, mesh, undefined, false);
                const sub1 = new SubMesh(0, 0, vCount, half, iCount - half, mesh, undefined, false);
                expect(sub0._geometryBoundingSnapshot).toBeNull();
                expect(sub1._geometryBoundingSnapshot).toBeNull();

                const unrefreshedCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(unrefreshedCapture.composeDrawCount).toBe(1);
                expect(unrefreshedCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                sub0.refreshBoundingInfo();
                sub1.refreshBoundingInfo();
                const refreshedCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(refreshedCapture.composeDrawCount).toBe(1);
                expect(refreshedCapture.mergeBoundsCalls[0][0]).toBeLessThan(0);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 3. mesh.subdivide(2), stale submesh indexCount / setIndices(..., dontForceSubMeshRecreation=true) / setVerticesData, and SubMesh shape stability & clone
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("subdivided", scene, new Vector3(0.5, 0.25, 2), 4.0, new Color3(0.4, 0.7, 1));
                mesh.subdivide(2);
                expect(mesh.subMeshes).toHaveLength(2);
                await warmScene(scene);

                // subdivide(2) refreshes from geometry -> tight bounds apply
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls[0][0]).toBeLessThan(0);

                // Mutating subMesh.indexCount invalidates snapshot -> fullscreen fallback
                const origCount = mesh.subMeshes[0].indexCount;
                mesh.subMeshes[0].indexCount = mesh.getTotalIndices();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
                mesh.subMeshes[0].indexCount = origCount;
                mesh.subMeshes[0].refreshBoundingInfo();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls[0][0]).toBeLessThan(0);

                // Replacing indices with dontForceSubMeshRecreation=true invalidates snapshot -> fullscreen fallback
                const indices = mesh.getIndices()!.slice();
                mesh.setIndices(indices, null, false, true);
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
                mesh.refreshBoundingInfo();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls[0][0]).toBeLessThan(0);

                // Replacing static position buffer with same vertex count leaves partial submeshes intact -> version mismatch forces fullscreen fallback
                const positions = mesh.getVerticesData(VertexBuffer.PositionKind)!.slice();
                mesh.setVerticesData(VertexBuffer.PositionKind, positions, false);
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
                mesh.refreshBoundingInfo();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls[0][0]).toBeLessThan(0);

                // SubMesh shape stability across createBoundingBox=false/true, refreshBoundingInfo, setBoundingInfo, and clone
                const vCount = mesh.getTotalVertices();
                const iCount = mesh.getTotalIndices();
                const half = Math.floor(iCount / 6) * 3;
                const shapedA = new SubMesh(0, 0, vCount, 0, half, mesh, undefined, true, false);
                const expectedKeys = Object.keys(shapedA);
                const shapedB = new SubMesh(0, 0, vCount, 0, half, mesh, undefined, false, false);
                expect(Object.keys(shapedB)).toEqual(expectedKeys);
                shapedA.refreshBoundingInfo();
                expect(Object.keys(shapedA)).toEqual(expectedKeys);
                const shrunkCloneSource = shapedA.clone(mesh);
                expect(Object.keys(shrunkCloneSource)).toEqual(expectedKeys);
                shrunkCloneSource.dispose();
                shapedA.setBoundingInfo(new BoundingInfo(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)));
                expect(Object.keys(shapedA)).toEqual(expectedKeys);

                // Cloning a partial submesh whose box was shrunk in place still preserves the true geometry snapshot so the clone falls back too
                mesh.subMeshes[0].getBoundingInfo().reConstruct(new Vector3(-0.05, -0.05, -0.05), new Vector3(0.05, 0.05, 0.05), mesh.getWorldMatrix());
                const clonedMesh = mesh.clone("clonedShrunk", null, true)!;
                clonedMesh.releaseSubMeshes();
                mesh.subMeshes[0].clone(clonedMesh, clonedMesh);
                mesh.subMeshes[1].clone(clonedMesh, clonedMesh);
                mesh.setEnabled(false);
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }
    });

    it("dispatches Mesh/InstancedMesh.refreshBoundingInfo through SubMesh subclass overrides and leaves geometry snapshot null for fullscreen fallback", async () => {
        // 1. Subclass overriding refreshBoundingInfo without calling super: computes custom bounds directly
        {
            class CustomBoundsSubMesh extends SubMesh {
                declare public refreshCalls: number;
                declare public lastData: Nullable<FloatArray>;
                declare public customHalfExtent: number;

                public override refreshBoundingInfo(data: Nullable<FloatArray> = null): SubMesh {
                    this.refreshCalls = (this.refreshCalls ?? 0) + 1;
                    this.lastData = data;
                    const e = this.customHalfExtent ?? 0.05;
                    const min = new Vector3(-e, -e, -e);
                    const max = new Vector3(e, e, e);
                    const existing = this.getBoundingInfo();
                    if (existing) {
                        existing.reConstruct(min, max, this.getMesh().getWorldMatrix());
                    } else {
                        (this as any)._boundingInfo = new BoundingInfo(min, max, this.getMesh().getWorldMatrix());
                    }
                    return this;
                }
            }

            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("customSubMeshBox", scene, new Vector3(0.5, 0.25, 2), 4.0, new Color3(1, 0.4, 0.1));
                await warmScene(scene);

                const vCount = mesh.getTotalVertices();
                const iCount = mesh.getTotalIndices();
                const half = Math.floor(iCount / 6) * 3;
                mesh.releaseSubMeshes();
                const sub0 = new CustomBoundsSubMesh(0, 0, vCount, 0, half, mesh);
                const sub1 = new CustomBoundsSubMesh(0, 0, vCount, half, iCount - half, mesh);

                expect(sub0.refreshCalls).toBe(1);
                expect(sub1.refreshCalls).toBe(1);
                expect(sub0._geometryBoundingSnapshot).toBeNull();
                expect(sub1._geometryBoundingSnapshot).toBeNull();

                // Mesh.refreshBoundingInfo() must dispatch through the subclass override with position data and update custom bounds
                sub0.customHalfExtent = 0.25;
                sub1.customHalfExtent = 0.35;
                mesh.refreshBoundingInfo();

                expect(sub0.refreshCalls).toBe(2);
                expect(sub1.refreshCalls).toBe(2);
                expect(sub0.lastData).not.toBeNull();
                expect(sub1.lastData).not.toBeNull();
                expect(sub0.getBoundingInfo().boundingBox.maximum.x).toBeCloseTo(0.25, 5);
                expect(sub1.getBoundingInfo().boundingBox.maximum.x).toBeCloseTo(0.35, 5);
                expect(sub0._geometryBoundingSnapshot).toBeNull();
                expect(sub1._geometryBoundingSnapshot).toBeNull();

                // GlowLayer must fall back to fullscreen because custom SubMesh bounds have no geometry snapshot
                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // InstancedMesh.refreshBoundingInfo() must also dispatch through the SubMesh subclass override
                const instance = mesh.createInstance("customSubMeshInstance");
                instance.releaseSubMeshes();
                const instSub0 = new CustomBoundsSubMesh(0, 0, vCount, 0, half, instance, mesh);
                const instSub1 = new CustomBoundsSubMesh(0, 0, vCount, half, iCount - half, instance, mesh);
                instSub0.customHalfExtent = 0.15;
                instSub1.customHalfExtent = 0.2;
                instance.refreshBoundingInfo();

                expect(instSub0.refreshCalls).toBe(2);
                expect(instSub1.refreshCalls).toBe(2);
                expect(instSub0.lastData).not.toBeNull();
                expect(instSub1.lastData).not.toBeNull();
                expect(instSub0.getBoundingInfo().boundingBox.maximum.x).toBeCloseTo(0.15, 5);
                expect(instSub1.getBoundingInfo().boundingBox.maximum.x).toBeCloseTo(0.2, 5);
                expect(instSub0._geometryBoundingSnapshot).toBeNull();
                expect(instSub1._geometryBoundingSnapshot).toBeNull();
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 2. Subclass overriding refreshBoundingInfo by calling super.refreshBoundingInfo() (no args) and mutating bounds in place
        {
            class SuperShrinkingSubMesh extends SubMesh {
                declare public refreshCalls: number;
                declare public shrinkFactor: number;

                public override refreshBoundingInfo(_data: Nullable<FloatArray> = null): SubMesh {
                    this.refreshCalls = (this.refreshCalls ?? 0) + 1;
                    // Calling super with no args would pass isRawGeometry=true; snapshot must still remain null!
                    super.refreshBoundingInfo();
                    const factor = this.shrinkFactor ?? 0.1;
                    const bi = this.getBoundingInfo();
                    if (bi && factor !== 1) {
                        bi.scale(factor);
                    }
                    return this;
                }
            }

            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("superShrinkSubMeshBox", scene, new Vector3(0.5, 0.25, 2), 4.0, new Color3(0.2, 0.9, 0.5));
                await warmScene(scene);

                const vCount = mesh.getTotalVertices();
                const iCount = mesh.getTotalIndices();
                const half = Math.floor(iCount / 6) * 3;
                mesh.releaseSubMeshes();
                const sub0 = new SuperShrinkingSubMesh(0, 0, vCount, 0, half, mesh);
                const sub1 = new SuperShrinkingSubMesh(0, 0, vCount, half, iCount - half, mesh);

                // Even right after construction (which calls this.refreshBoundingInfo()), snapshot must be null
                expect(sub0.refreshCalls).toBe(1);
                expect(sub1.refreshCalls).toBe(1);
                expect(sub0._geometryBoundingSnapshot).toBeNull();
                expect(sub1._geometryBoundingSnapshot).toBeNull();

                // Mesh.refreshBoundingInfo() invokes the override, preserves shrunken bounds, and keeps snapshot null
                mesh.refreshBoundingInfo();
                expect(sub0.refreshCalls).toBe(2);
                expect(sub1.refreshCalls).toBe(2);
                expect(sub0._geometryBoundingSnapshot).toBeNull();
                expect(sub1._geometryBoundingSnapshot).toBeNull();
                expect(sub0.getBoundingInfo().boundingBox.extendSize.length()).toBeLessThan(1.0);
                expect(sub1.getBoundingInfo().boundingBox.extendSize.length()).toBeLessThan(1.0);

                const shrunkCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(shrunkCapture.composeDrawCount).toBe(1);
                expect(shrunkCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Even when the override calls super.refreshBoundingInfo() without shrinking, snapshot stays null -> fullscreen fallback
                sub0.shrinkFactor = 1;
                sub1.shrinkFactor = 1;
                mesh.refreshBoundingInfo();
                expect(sub0.refreshCalls).toBe(3);
                expect(sub1.refreshCalls).toBe(3);
                expect(sub0._geometryBoundingSnapshot).toBeNull();
                expect(sub1._geometryBoundingSnapshot).toBeNull();

                const nonShrunkCapture = renderAndCaptureCompose(scene, engine, glow);
                expect(nonShrunkCapture.composeDrawCount).toBe(1);
                expect(nonShrunkCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 3. Instance-level override attached after construction clears any pre-existing snapshot on mesh.refreshBoundingInfo()
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("instanceOverrideSubMeshBox", scene, new Vector3(0.5, 0.25, 2), 4.0, new Color3(0.6, 0.4, 1));
                mesh.subdivide(2);
                await warmScene(scene);

                // Baseline standard partial submeshes have snapshots and tight bounds
                expect(mesh.subMeshes[0]._geometryBoundingSnapshot).not.toBeNull();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls[0][0]).toBeLessThan(0);

                let overrideCalls = 0;
                mesh.subMeshes[0].refreshBoundingInfo = function (this: SubMesh) {
                    overrideCalls++;
                    return this;
                };

                // Even before mesh.refreshBoundingInfo(), an overridden subMesh falls back to fullscreen
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // mesh.refreshBoundingInfo() calls the instance override and clears the stale snapshot
                mesh.refreshBoundingInfo();
                expect(overrideCalls).toBe(1);
                expect(mesh.subMeshes[0]._geometryBoundingSnapshot).toBeNull();
                expect(renderAndCaptureCompose(scene, engine, glow).mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }
    });

    it("records clear provenance during the tracked render and falls back to fullscreen on custom mainTexture.onClearObservable observers or retained non-black textures", async () => {
        // 1. Non-black custom clear observer on mainTexture.onClearObservable with NO emitters must NOT skip compose and must compose fullscreen
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                // Only a non-emissive mesh (0 emitters)
                createBox("nonEmissiveOnly", scene, new Vector3(0, 0, 0), 1.0);
                await warmScene(scene);

                // Baseline with only layer's own black clear skips compose
                const baseline = renderAndCaptureCompose(scene, engine, glow);
                expect(baseline.composeDrawCount).toBe(0);

                // Adding a non-black custom clear observer must force fullscreen compose even with 0 emitters
                const customObs = glow.mainTexture.onClearObservable.add((eng) => {
                    eng.clear(new Color4(0.25, 0.1, 0, 1), true, true, true);
                });
                const withCustomClear = renderAndCaptureCompose(scene, engine, glow);
                expect(withCustomClear.composeDrawCount).toBe(1);
                expect(withCustomClear.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Removing the custom clear observer (and draining deferred removal) restores skip
                glow.mainTexture.onClearObservable.remove(customObs);
                await new Promise((resolve) => setTimeout(resolve, 0));
                const afterRemove = renderAndCaptureCompose(scene, engine, glow);
                expect(afterRemove.composeDrawCount).toBe(0);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 2. Clearing onClearObservable (so layer's own clear does not run) falls back to fullscreen even with 0 emitters
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                await warmScene(scene);
                glow.mainTexture.onClearObservable.clear();
                glow.mainTexture.clearColor = new Color4(0.3, 0, 0, 1);

                const capture = renderAndCaptureCompose(scene, engine, glow);
                expect(capture.composeDrawCount).toBe(1);
                expect(capture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }

        // 3. Texture retained from an earlier render with a non-black neutralColor stays fullscreen even after neutralColor is reset to black
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                glow.neutralColor = new Color4(0.2, 0.05, 0, 1);
                await warmScene(scene);

                glow.mainTexture.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
                const firstRender = renderAndCaptureCompose(scene, engine, glow);
                expect(firstRender.composeDrawCount).toBe(1);
                expect(firstRender.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Reset neutralColor to black without re-rendering mainTexture (retained non-black texture!)
                glow.neutralColor = new Color4(0, 0, 0, 1);
                const retainedRender = renderAndCaptureCompose(scene, engine, glow);
                expect(retainedRender.composeDrawCount).toBe(1);
                expect(retainedRender.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

                // Once mainTexture actually re-renders with black neutralColor, compose can skip again
                glow.mainTexture.resetRefreshCounter();
                const reRenderedBlack = renderAndCaptureCompose(scene, engine, glow);
                expect(reRenderedBlack.composeDrawCount).toBe(0);
            } finally {
                await vi.dynamicImportSettled();
                scene.dispose();
                engine.dispose();
            }
        }
    });

    it("applies tight merge bounds to default FrameGraphGlowLayerTask when no particles or sprites are dispatched, and falls back when they are dispatched or neutralColor is non-black", async () => {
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
            const camera = new FreeCamera("fgCam", new Vector3(0, 0, -10), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const { mesh: emitter, mat } = createBox("fgEmitter", scene, new Vector3(2, 1.5, 0), 0.5, new Color3(1, 0.5, 0));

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
            objectTask.objectList = { meshes: [emitter] };
            frameGraph.addTask(objectTask);

            // Default FrameGraphGlowLayerTask: do NOT disable renderParticles, renderSprites, or enableBoundingBoxRendering
            const glowTask = new FrameGraphGlowLayerTask("glow", frameGraph, scene, { mainTextureRatio: 0.5, blurKernelSize: 32 });
            glowTask.targetTexture = objectTask.outputTexture;
            glowTask.objectRendererTask = objectTask;
            expect(glowTask.objectRendererForLayer.renderParticles).toBe(true);
            expect(glowTask.objectRendererForLayer.renderSprites).toBe(true);
            frameGraph.addTask(glowTask);

            await frameGraph.buildAsync();
            frameGraph.execute();
            await vi.dynamicImportSettled();
            frameGraph.execute();
            await vi.dynamicImportSettled();

            const executeAndCapture = (): IMergeBoundsCapture => {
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
            };

            // 1. Default FrameGraphGlowLayerTask with no dispatched particles/sprites gets tight bounds!
            const tightCapture = executeAndCapture();
            expect(tightCapture.composeDrawCount).toBe(1);
            expect(tightCapture.mergeBoundsCalls).toHaveLength(1);
            expect(tightCapture.mergeBoundsCalls[0][0]).toBeLessThan(-0.5);
            expect(tightCapture.mergeBoundsCalls[0][1]).toBeLessThan(-0.5);

            // 2. Unstarted particle system is NOT dispatched -> still gets tight bounds
            const particleSystem = new ParticleSystem("fgParticles", 10, scene);
            particleSystem.emitter = Vector3.Zero();
            objectTask.objectList.particleSystems = [particleSystem];
            const unstartedPsCapture = executeAndCapture();
            expect(unstartedPsCapture.composeDrawCount).toBe(1);
            expect(unstartedPsCapture.mergeBoundsCalls[0][0]).toBeLessThan(-0.5);

            // 3. Started particle system dispatched into the layer pass -> falls back to fullscreen
            particleSystem.start();
            const startedPsCapture = executeAndCapture();
            expect(startedPsCapture.composeDrawCount).toBe(1);
            expect(startedPsCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

            // 4. Excluding particles from objectList restores tight bounds
            objectTask.objectList.particleSystems = [];
            const excludedPsCapture = executeAndCapture();
            expect(excludedPsCapture.composeDrawCount).toBe(1);
            expect(excludedPsCapture.mergeBoundsCalls[0][0]).toBeLessThan(-0.5);

            // 5. SpriteManager dispatched into the layer pass -> falls back to fullscreen
            const spriteManager = new SpriteManager("fgSprites", "", 1, 1, scene);
            objectTask.objectList.spriteManagers = [spriteManager];
            const spriteCapture = executeAndCapture();
            expect(spriteCapture.composeDrawCount).toBe(1);
            expect(spriteCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

            // 6. Empty spriteManagers array excludes sprites -> restores tight bounds
            objectTask.objectList.spriteManagers = [];
            const excludedSpritesCapture = executeAndCapture();
            expect(excludedSpritesCapture.composeDrawCount).toBe(1);
            expect(excludedSpritesCapture.mergeBoundsCalls[0][0]).toBeLessThan(-0.5);

            // 7. Non-black neutralColor cleared by FrameGraphClearTextureTask with 0 emitters -> falls back to fullscreen
            mat.emissiveColor = new Color3(0, 0, 0);
            const noEmitterCapture = executeAndCapture();
            expect(noEmitterCapture.composeDrawCount).toBe(0);

            glowTask.layer.neutralColor.set(0.2, 0, 0, 1);
            const nonBlackClearCapture = executeAndCapture();
            expect(nonBlackClearCapture.composeDrawCount).toBe(1);
            expect(nonBlackClearCapture.mergeBoundsCalls).toEqual([[0, 0, 0, 0]]);

            spriteManager.dispose();
            particleSystem.dispose();
        } finally {
            await vi.dynamicImportSettled();
            frameGraph.dispose();
            scene.dispose();
            engine.dispose();
        }
    });
});
