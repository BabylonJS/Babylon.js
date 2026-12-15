import { describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { VertexBuffer } from "core/Buffers/buffer";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { Effect } from "core/Materials/effect";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Color3, Color4 } from "core/Maths/math.color";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { MeshBuilder } from "core/Meshes/meshBuilder";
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

        // 7. showBoundingBox (when disableBoundingBoxesFromEffectLayer is false vs true)
        {
            const { engine, scene, glow } = createSceneWithGlow();
            try {
                const { mesh } = createBox("bbox", scene, new Vector3(2, 1, 0), 0.5, new Color3(1, 1, 1));
                mesh.showBoundingBox = true;
                await warmScene(scene);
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
});
